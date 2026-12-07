import { packager } from '@electron/packager';
import { resolve } from 'node:path';

const applications = await packager({
  dir: '.', name: 'Riverline', out: 'release', overwrite: true,
  extraResource: [resolve('native-bin')],
  ignore: [/^\/(?:dist|native|native-bin|native-build|release|test|\.openai|\.build-cache)(?:\/|$)/]
});
for (const application of applications) console.log(application);
