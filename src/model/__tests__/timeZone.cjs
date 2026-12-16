const { TestEnvironment } = require('jest-environment-node');

// Set TZ outside Jest's sandbox, where process.env is a copy.
module.exports = class TimeZoneEnvironment extends TestEnvironment {
  async setup() {
    this.previousTZ = process.env.TZ;
    await super.setup();
    this.global.setTimeZone = (zone) => { process.env.TZ = zone; };
  }

  async teardown() {
    if (this.previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = this.previousTZ;
    await super.teardown();
  }
};
