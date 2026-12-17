export const PREBUILD_PACKAGE = "@ontomato/skill-scripts";
export const CONTRACTS_PACKAGE = "@ontomato/contracts";
export const ROOT_PACKAGE = "ontoplato";
/** Packages whose tests run under the separate script suite. */
export const SCRIPT_TEST_ONLY_PACKAGES = ["@ontomato/apps-sdk"];
export const DEDICATED_TEST_PACKAGES = ["@ontomato/workbench-server", "@ontomato/platform-web"];
export const WEB_TEST_PACKAGE = "@ontomato/workbench";
export const WEB_TEST_SHARDS = 2;

export function catchAllPackageExclusions(includeDedicated = true) {
  return [ROOT_PACKAGE, CONTRACTS_PACKAGE, ...SCRIPT_TEST_ONLY_PACKAGES, ...(includeDedicated ? DEDICATED_TEST_PACKAGES : [])];
}
