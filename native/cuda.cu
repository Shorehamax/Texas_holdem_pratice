#include <cstddef>
#include <cuda_runtime.h>

#include "rank.hpp"

namespace riverline {
__global__ void evaluate(const std::uint8_t* cards, std::size_t count, std::uint32_t* scores) {
  const std::size_t index = blockDim.x * blockIdx.x + threadIdx.x;
  if (index < count) scores[index] = rank(cards + index * 7);
}

bool cuda_rank(const std::uint8_t* cards, std::size_t count, std::uint32_t* scores) {
  int devices = 0;
  if (cudaGetDeviceCount(&devices) != cudaSuccess || devices == 0) return false;
  std::uint8_t* input = nullptr;
  std::uint32_t* output = nullptr;
  bool ok = cudaMalloc(&input, count * 7) == cudaSuccess &&
    cudaMalloc(&output, count * sizeof(*output)) == cudaSuccess &&
    cudaMemcpy(input, cards, count * 7, cudaMemcpyHostToDevice) == cudaSuccess;
  if (ok) {
    constexpr int threads = 128;
    evaluate<<<(count + threads - 1) / threads, threads>>>(input, count, output);
    ok = cudaGetLastError() == cudaSuccess &&
      cudaMemcpy(scores, output, count * sizeof(*output), cudaMemcpyDeviceToHost) == cudaSuccess;
  }
  if (input) cudaFree(input);
  if (output) cudaFree(output);
  return ok;
}
}
