/** Runs plugins/withFontSizeChange.js on a manifest like the one Expo generates. */
import withFontSizeChange from '../../plugins/withFontSizeChange';

const manifest = (configChanges: string | undefined) => ({
  manifest: {
    $: {}, application: [{
      $: { 'android:name': '.MainApplication' },
      activity: [{ $: { 'android:name': '.MainActivity', ...(configChanges ? { 'android:configChanges': configChanges } : {}) } }],
    }],
  },
});

/** What prebuild makes of the main activity's `configChanges`. */
async function prebuild(configChanges: string | undefined): Promise<string> {
  const config: any = withFontSizeChange({ name: 'App', slug: 'app' });
  const result = await config.mods.android.manifest({ ...config, modRequest: {}, modResults: manifest(configChanges) });
  return result.modResults.manifest.application[0].activity[0].$['android:configChanges'];
}

it('lets the activity live through a change of font size', async () => {
  expect(await prebuild('keyboard|uiMode')).toBe('keyboard|uiMode|fontScale');
});

it('adds nothing twice', async () => {
  expect(await prebuild('keyboard|fontScale|uiMode')).toBe('keyboard|fontScale|uiMode');
});

it('fails when Expo no longer lists the changes, rather than dropping its own', async () => {
  await expect(prebuild(undefined)).rejects.toThrow('withFontSizeChange');
});
