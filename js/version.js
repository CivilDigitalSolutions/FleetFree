// Fleet's version, shown in the corner of the app.
// VERSION goes up with each release (keep it the same as package.json).
// BUILD is filled in with the commit when GitHub Actions publishes the site.
export const VERSION = '1.8.0';
export const BUILD = 'dev';
export const versionLabel = `v${VERSION}`;
export const buildLabel = BUILD === 'dev' ? `v${VERSION} (local copy)` : `v${VERSION} (build ${BUILD})`;
