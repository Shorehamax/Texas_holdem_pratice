import { spawnSync } from 'node:child_process';

const configure = ['-S', 'native', '-B', 'native-build', '-DCMAKE_BUILD_TYPE=Release'];
if (process.argv.includes('--cpu')) configure.push('-DRIVERLINE_ENABLE_CUDA=OFF');
else {
  configure.push('-DRIVERLINE_ENABLE_CUDA=ON');
  if (process.env.CUDACXX) configure.push('-DCMAKE_CUDA_COMPILER=' + process.env.CUDACXX);
}
for (const args of [configure, ['--build', 'native-build', '--config', 'Release'], ['--install', 'native-build', '--config', 'Release', '--prefix', 'native-bin']]) {
  const result = spawnSync('cmake', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
