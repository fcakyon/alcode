// An upload reaches internal testers only. This gives the build to the public link's group too:
//   node .github/scripts/asc-publish-beta.mjs <build number>
import * as NodeTimersPromises from "node:timers/promises";

import { createAscJwt, DEFAULT_BUNDLE_ID } from "./asc-next-build-number.mjs";

const POLL_MS = 30_000;
const MAX_POLLS = 50;

async function asc(path, body) {
  const response = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      // Processing can outlast one token, so each request signs its own.
      Authorization: `Bearer ${createAscJwt({ keyId: process.env.APPLE_API_KEY_ID, issuerId: process.env.APPLE_API_ISSUER, privateKeyPem: process.env.APPLE_API_KEY })}`,
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`App Store Connect ${response.status} for ${path}: ${text}`);
  return text ? JSON.parse(text).data : undefined;
}

async function processedBuild(app, version) {
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll > 0) await NodeTimersPromises.setTimeout(POLL_MS);
    const [build] = await asc(`builds?filter[app]=${app}&filter[version]=${version}`);
    const state = build?.attributes.processingState;
    if (state === "VALID") return build;
    if (state === "INVALID" || state === "FAILED") throw new Error(`Build ${version} is ${state}`);
  }
  throw new Error(`Build ${version} is still not processed`);
}

const version = process.argv[2];
const [app] = await asc(`apps?filter[bundleId]=${DEFAULT_BUNDLE_ID}`);
const groups = await asc(`betaGroups?filter[app]=${app.id}&filter[publicLinkEnabled]=true`);
if (groups.length === 0) throw new Error("No TestFlight group has a public link");
const { id, type } = await processedBuild(app.id, version);
for (const group of groups) {
  await asc(`betaGroups/${group.id}/relationships/builds`, { data: [{ type, id }] });
  console.log(`Added build ${version} to ${group.attributes.name}`);
}
// Apple reviews one build of a version at a time. The next upload is submitted instead.
const [inReview] = await asc(
  `builds?filter[app]=${app.id}&filter[betaAppReviewSubmission.betaReviewState]=WAITING_FOR_REVIEW,IN_REVIEW`,
);
if (inReview) {
  console.log(`Not submitted: build ${inReview.attributes.version} is still in beta review`);
} else {
  await asc("betaAppReviewSubmissions", {
    data: { type: "betaAppReviewSubmissions", relationships: { build: { data: { type, id } } } },
  });
  console.log(`Submitted build ${version} for beta review`);
}
