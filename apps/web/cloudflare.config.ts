export default {
  worker: {
    name: "akyon-t3-web",
    compatibilityDate: "2026-12-21",
    workersDev: false,
    // The second serves links and browser pairings made before the AlCode rename.
    domains: ["alcode.akyonlabs.com", "t3.akyonlabs.com"],
    assets: { notFoundHandling: "single-page-application" },
  },
};
