import { releaseVersion } from '../releaseVersion';

describe('releaseVersion', () => {
  it('reads the version and an ever-growing versionCode from the tag', () => {
    expect(releaseVersion('v0.1.2')).toEqual({ version: '0.1.2', versionCode: 1002 });
    expect(releaseVersion('v2.13.7').versionCode).toBe(2013007);
  });

  it('refuses anything that is not vMAJOR.MINOR.PATCH with minor and patch below 1000', () => {
    for (const bad of ['0.1.2', 'v1.2', 'v01.2.3', 'v1.1000.0', 'v1.0.1000', 'v1.2.3-beta'])
      expect(() => releaseVersion(bad)).toThrow();
  });

  it('refuses versionCodes Android does not take: 0, and more than 2100000000', () => {
    for (const bad of ['v0.0.0', 'v2100.0.1', 'v9007199254740993.0.0'])
      expect(() => releaseVersion(bad)).toThrow();
    expect(releaseVersion('v2100.0.0').versionCode).toBe(2100000000);
  });
});
