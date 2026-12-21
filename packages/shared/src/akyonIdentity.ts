import * as Schema from "effect/Schema";

export const AkyonSessionClient = Schema.Literals(["akyon-web", "akyon-desktop", "akyon-mobile"]);
const parse = Schema.decodeUnknownSync(
  Schema.Struct({
    sub: Schema.NonEmptyString,
    client_id: Schema.Union([AkyonSessionClient, Schema.Literal("akyon-cli")]),
    resource: Schema.String,
    scope: Schema.String,
    email: Schema.NonEmptyString,
    email_verified: Schema.Literal(true),
    name: Schema.optional(Schema.String),
  }),
);

export function readAkyonIdentity(body: unknown, issuer: string) {
  const claims = parse(body);
  const scopes = claims.scope.split(" ");
  if (
    claims.resource !== issuer + "/connect" ||
    !scopes.includes("openid") ||
    !scopes.includes("email")
  ) {
    throw new Error("This grant does not authorize AlCode Connect.");
  }
  return claims;
}
