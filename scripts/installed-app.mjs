import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Use the full browser. Playwright's default Chromium headless shell lacks the
// desktop web app registry. Keep installation state out of the user's profile.
export class InstalledApp {
  constructor(channel, temporary, url) {
    this.channel = channel;
    this.home = temporary;
    this.manifestId = new URL('/', url).href;
    this.errors = [];
  }

  async start() {
    this.context = await chromium.launchPersistentContext(join(this.home, 'profile'), {
      channel: this.channel,
      locale: 'en-US',
      acceptDownloads: true,
      viewport: { width: 1366, height: 850 },
      env: {
        ...process.env, HOME: this.home,
        XDG_DATA_HOME: join(this.home, 'data'), XDG_CONFIG_HOME: join(this.home, 'config'),
      },
    });
    this.context.setDefaultTimeout(20000);
    this.context.on('weberror', error => this.errors.push(error.error().message));
    this.cdp = await this.context.browser().newBrowserCDPSession();
  }

  async install() {
    await this.start();
    const page = this.context.pages()[0];
    await page.goto(this.manifestId);
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const session = await this.context.newCDPSession(page);
    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
    assert.deepEqual(installabilityErrors, []);
    const manifestId = this.manifestId;
    await this.cdp.send('PWA.install', { manifestId, installUrlOrBundleUrl: manifestId });
    this.installed = true;
    // The DevTools installer can default to opening the app in a browser tab.
    await this.cdp.send('PWA.changeAppUserSettings', { manifestId, displayMode: 'standalone' });
    console.log(this.channel, this.context.browser().version(), 'installed', manifestId);
  }

  async launch() {
    const manifestId = this.manifestId;
    await this.cdp.send('PWA.getOsAppState', { manifestId });
    const tab = await this.context.newCDPSession(this.context.pages()[0]);
    const original = await tab.send('Browser.getWindowForTarget');
    const [page] = await Promise.all([
      this.context.waitForEvent('page'),
      this.cdp.send('PWA.launch', { manifestId }),
    ]);
    const app = await this.context.newCDPSession(page);
    assert.notEqual((await app.send('Browser.getWindowForTarget')).windowId, original.windowId);
    await page.waitForURL(manifestId);
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    assert(await page.evaluate(() => matchMedia('(display-mode: standalone)').matches), 'Expected a standalone app window');
    return page;
  }

  async restartOffline() {
    await this.context.close();
    this.context = undefined;
    await this.start();
    await this.context.setOffline(true);
    const page = await this.launch();
    // CDP-created windows can start navigating before Playwright attaches.
    // The server is already stopped. Check the original launch without reloading.
    const navigation = await page.evaluate(() => {
      const { workerStart, transferSize } = performance.getEntriesByType('navigation')[0];
      return { workerStart, transferSize, online: navigator.onLine };
    });
    console.log(this.channel, 'cold navigation', navigation);
    assert.equal(navigation.online, false, 'The app must start offline');
    assert(navigation.workerStart > 0 && navigation.transferSize === 0, 'Cold launch must use the service worker');
    await page.locator('header').waitFor();
    console.log(this.channel, 'cold standalone launch served by the worker');
    return page;
  }

  async close() {
    try {
      if (this.installed) {
        if (!this.context) await this.start();
        await this.cdp.send('PWA.uninstall', { manifestId: this.manifestId });
        console.log(this.channel, 'test app uninstalled');
      }
    } finally {
      await this.context?.close();
    }
    assert.deepEqual(this.errors, [], 'No uncaught exceptions in the installed application');
  }
}
