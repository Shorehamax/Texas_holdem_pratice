#include <cstddef>
#include <iostream>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

#include "rank.hpp"

int main() {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
#endif
  std::uint8_t header[4];
  if (!std::cin.read(reinterpret_cast<char*>(header), sizeof(header))) return 2;
  const std::size_t count = std::uint32_t(header[0]) | std::uint32_t(header[1]) << 8 |
    std::uint32_t(header[2]) << 16 | std::uint32_t(header[3]) << 24;
  if (count == 0 || count > 50'000) return 2;
  std::vector<std::uint8_t> cards(count * 7);
  if (!std::cin.read(reinterpret_cast<char*>(cards.data()), cards.size())) return 2;
  for (auto card : cards) if (card >= 52) return 2;
  std::vector<std::uint32_t> scores(count);
  bool accelerated = false;
#ifdef RIVERLINE_CUDA
  accelerated = riverline::cuda_rank(cards.data(), count, scores.data());
#endif
  if (!accelerated)
    for (std::size_t index = 0; index < count; ++index)
      scores[index] = riverline::rank(cards.data() + index * 7);

  std::cout << "{\"backend\":\"" << (accelerated ? "CUDA" : "Native CPU") << "\",\"ranks\":[";
  for (std::size_t index = 0; index < count; ++index) {
    if (index) std::cout << ',';
    std::cout << scores[index];
  }
  std::cout << "]}\n";
}
