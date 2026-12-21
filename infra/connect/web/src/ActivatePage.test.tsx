import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  PBOAuthError,
  type DeviceAuthorization,
  type DeviceConsentClient,
} from "pocketbase-auth/oauth";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { oauth, pb } from "./pb";
import { ActivatePage, DeviceApproval, normalizeUserCode } from "./ActivatePage";

const REQUEST: DeviceAuthorization = {
  request_id: "req_1",
  expected_user_id: "user_1",
  client_id: "akyon-cli",
  client_name: "AlCode Connect Command line",
  resource: "https://connect.akyonlabs.com/connect",
  scopes: ["openid", "email"],
  scope_details: [{ name: "openid", title: "Account ID" }],
};

const fakeClient = (overrides: Partial<DeviceConsentClient> = {}): DeviceConsentClient => ({
  previewDevice: vi.fn().mockResolvedValue(REQUEST),
  decideDevice: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

const renderApproval = (client: DeviceConsentClient, code: string) =>
  render(
    <DeviceApproval
      client={client}
      account="ada@example.com"
      code={code}
      onCodeChange={() => {}}
      onSwitchAccount={() => {}}
    />,
  );

afterEach(cleanup);

describe("normalizeUserCode", () => {
  it("keeps ten uppercase letters and digits from pasted or linked codes", () => {
    expect(normalizeUserCode(" abcde-fghij ")).toBe("ABCDEFGHIJ");
    expect(normalizeUserCode("ABCDE-FGHIJ-XYZ")).toBe("ABCDEFGHIJ");
  });
});

it("shows approval after a redirect with a restored PocketBase session", async () => {
  const preview = vi.spyOn(oauth, "previewDevice").mockResolvedValue(REQUEST);
  const payload = btoa(JSON.stringify({ exp: 4_102_444_800 }));
  window.history.replaceState(null, "", "/activate#user_code=ABCDE-FGHIJ");
  pb.authStore.save("test." + payload + ".test", {
    id: "user_1",
    email: "ada@example.test",
    collectionId: "users",
    collectionName: "users",
  });
  try {
    render(<ActivatePage />);
    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();
    expect(preview).toHaveBeenCalledExactlyOnceWith("ABCDEFGHIJ");
  } finally {
    cleanup();
    pb.authStore.clear();
    preview.mockRestore();
    window.history.replaceState(null, "", "/");
  }
});

describe("DeviceApproval", () => {
  it("previews a linked code but approves only after explicit confirmation", async () => {
    const client = fakeClient();
    renderApproval(client, "ABCDEFGHIJ");

    expect(await screen.findByText("Command line")).toBeTruthy();
    expect(client.previewDevice).toHaveBeenCalledWith("ABCDEFGHIJ");

    const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(approve);
    expect(client.decideDevice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(approve);
    expect(await screen.findByText("Device connected")).toBeTruthy();
    expect(client.decideDevice).toHaveBeenCalledWith("ABCDEFGHIJ", REQUEST, "approve", {
      label: "",
    });
  });

  it("names the client once and summarizes every requested scope", async () => {
    const client = fakeClient({
      previewDevice: vi.fn().mockResolvedValue({
        ...REQUEST,
        scopes: ["openid", "profile", "email", "files", "beta"],
        scope_details: [
          { name: "openid", title: "Account ID" },
          { name: "profile", title: "Display name" },
          { name: "email", title: "Verified email" },
          { name: "files", title: "Read your files", description: "Includes shared files" },
        ],
      }),
    });
    renderApproval(client, "ABCDEFGHIJ");

    expect(
      (await screen.findByRole("heading", { level: 1 })).textContent?.replace(/\s+/g, " "),
    ).toBe("Command line sign-in");
    expect(screen.queryByText(/AlCode Connect Command line/)).toBeNull();
    const scopes = screen.getByRole("list", { name: "Access requested" });
    expect([...scopes.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Account ID",
      "Display name",
      "Verified email",
      "Read your files (Includes shared files)",
      "beta",
    ]);
    expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /codes match/ })).toBeTruthy();
  });

  it("lets a person deny without confirming", async () => {
    const client = fakeClient();
    renderApproval(client, "ABCDEFGHIJ");
    fireEvent.click(await screen.findByRole("button", { name: "Deny" }));
    expect(await screen.findByText("Request denied")).toBeTruthy();
    expect(client.decideDevice).toHaveBeenCalledWith("ABCDEFGHIJ", REQUEST, "deny");
  });

  it("returns to code entry with the reason when the code is unknown or expired", async () => {
    const client = fakeClient({
      previewDevice: vi
        .fn()
        .mockRejectedValue(new PBOAuthError("unknown", { code: "invalid_request" })),
    });
    renderApproval(client, "ABCDEFGHIJ");
    expect((await screen.findByRole("alert")).textContent).toMatch(/invalid or has expired/);
    expect(screen.getByLabelText("Device code")).toBeTruthy();

    vi.mocked(client.previewDevice).mockResolvedValue(REQUEST);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Command line")).toBeTruthy();
    expect(client.previewDevice).toHaveBeenCalledTimes(2);
  });

  it("looks a linked code up once under StrictMode", async () => {
    const client = fakeClient();
    render(
      <StrictMode>
        <DeviceApproval
          client={client}
          account="ada@example.com"
          code="ABCDEFGHIJ"
          onCodeChange={() => {}}
          onSwitchAccount={() => {}}
        />
      </StrictMode>,
    );
    expect(await screen.findByText("Command line")).toBeTruthy();
    expect(client.previewDevice).toHaveBeenCalledTimes(1);
  });

  it("ignores a lookup that finishes after the account changed", async () => {
    let resolveFirst = (_: DeviceAuthorization) => {};
    const first = fakeClient({
      previewDevice: vi.fn(
        () => new Promise<DeviceAuthorization>((resolve) => (resolveFirst = resolve)),
      ),
    });
    const second = fakeClient({
      previewDevice: vi.fn().mockResolvedValue({ ...REQUEST, client_name: "Second device" }),
    });
    const approval = (client: DeviceConsentClient, account: string) => (
      <DeviceApproval
        key={account}
        client={client}
        account={account}
        code="ABCDEFGHIJ"
        onCodeChange={() => {}}
        onSwitchAccount={() => {}}
      />
    );
    const { rerender } = render(approval(first, "ada@example.com"));
    rerender(approval(second, "grace@example.com"));
    expect(await screen.findByText("Second device")).toBeTruthy();
    await act(async () => resolveFirst(REQUEST));
    expect(screen.queryByText("Command line")).toBeNull();
  });

  it("prefills and forwards the device label on approve without trimming", async () => {
    const labeled = { ...REQUEST, label: "work-mac" };
    const client = fakeClient({ previewDevice: vi.fn().mockResolvedValue(labeled) });
    renderApproval(client, "ABCDEFGHIJ");

    const input = (await screen.findByLabelText(/Device name/)) as HTMLInputElement;
    expect(input.value).toBe("work-mac");

    fireEvent.change(input, { target: { value: "  akyon-server  " } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText("Device connected")).toBeTruthy();
    expect(screen.getByText(/akyon-server is signed in/)).toBeTruthy();
    expect(client.decideDevice).toHaveBeenCalledWith("ABCDEFGHIJ", labeled, "approve", {
      label: "  akyon-server  ",
    });
  });

  it("sends an empty label override when clearing a prefilled device name", async () => {
    const labeled = { ...REQUEST, label: "work-mac" };
    const client = fakeClient({ previewDevice: vi.fn().mockResolvedValue(labeled) });
    renderApproval(client, "ABCDEFGHIJ");

    const input = (await screen.findByLabelText(/Device name/)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText("Device connected")).toBeTruthy();
    expect(client.decideDevice).toHaveBeenCalledWith("ABCDEFGHIJ", labeled, "approve", {
      label: "",
    });
  });

  it("keeps the review step open on label validation errors", async () => {
    const client = fakeClient({
      decideDevice: vi
        .fn()
        .mockRejectedValue(
          new PBOAuthError("label must be 80 characters or fewer", { code: "invalid_request" }),
        ),
    });
    renderApproval(client, "ABCDEFGHIJ");

    const input = (await screen.findByLabelText(/Device name/)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "a".repeat(81) } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("label must be 80 characters or fewer");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(alert.id).toBe("device-label-error");

    fireEvent.change(input, { target: { value: "work-mac" } });
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeNull();
  });

  it("asks for the code without looking anything up when none was linked", () => {
    const client = fakeClient();
    renderApproval(client, "");
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(client.previewDevice).not.toHaveBeenCalled();
  });
});
