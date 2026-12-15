const { TestEnvironment } = require('jest-environment-node');

// Set TZ outside Jest's sandbox, where process.env is a copy.
module.exports = class NewYorkEnvironment extends TestEnvironment {
  async setup() {
    this.previousTZ = process.env.TZ;
    process.env.TZ = 'America/New_York';
    await super.setup();
  }

  async teardown() {
    if (this.previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = this.previousTZ;
    await super.teardown();
  }
};
