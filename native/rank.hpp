#pragma once

#include <cstddef>
#include <cstdint>

#ifdef __CUDACC__
#define RIVERLINE_HD __host__ __device__
#else
#define RIVERLINE_HD
#endif

namespace riverline {
RIVERLINE_HD inline int straight(int mask) {
  for (int high = 12; high >= 4; --high)
    if (((mask >> (high - 4)) & 31) == 31) return high + 2;
  return (mask & 4111) == 4111 ? 5 : 0;
}

RIVERLINE_HD inline int high_card(int& mask) {
  for (int rank = 12; rank >= 0; --rank) {
    if (mask & (1 << rank)) {
      mask &= ~(1 << rank);
      return rank + 2;
    }
  }
  return 0;
}

RIVERLINE_HD inline std::uint32_t pack(int category, int a = 0, int b = 0, int c = 0, int d = 0, int e = 0) {
  return (category << 20) | (a << 16) | (b << 12) | (c << 8) | (d << 4) | e;
}

RIVERLINE_HD inline std::uint32_t top_cards(int category, int mask) {
  int ranks[5];
  for (auto& rank : ranks) rank = high_card(mask);
  return pack(category, ranks[0], ranks[1], ranks[2], ranks[3], ranks[4]);
}

RIVERLINE_HD inline std::uint32_t rank(const std::uint8_t* cards) {
  int counts[13] = {};
  int suits[4] = {};
  int suit_counts[4] = {};
  int mask = 0;
  for (int index = 0; index < 7; ++index) {
    auto card = cards[index];
    int rank = card % 13;
    int suit = card / 13;
    ++counts[rank];
    ++suit_counts[suit];
    suits[suit] |= 1 << rank;
    mask |= 1 << rank;
  }
  int flush = 0;
  for (int suit = 0; suit < 4; ++suit) {
    if (suit_counts[suit] >= 5) {
      flush = suits[suit];
      break;
    }
  }
  int flush_high = straight(flush);
  if (flush_high) return pack(8, flush_high);
  int pairs[3] = {};
  int pair_count = 0;
  int trips[2] = {};
  int trip_count = 0;
  for (int rank = 12; rank >= 0; --rank) {
    int value = rank + 2;
    if (counts[rank] == 4) {
      mask &= ~(1 << rank);
      return pack(7, value, high_card(mask));
    }
    if (counts[rank] == 3) trips[trip_count++] = value;
    if (counts[rank] == 2) pairs[pair_count++] = value;
  }
  if (trip_count && (trip_count > 1 || pair_count)) {
    int pair = trips[1] > pairs[0] ? trips[1] : pairs[0];
    return pack(6, trips[0], pair);
  }
  if (flush) return top_cards(5, flush);
  int straight_high = straight(mask);
  if (straight_high) return pack(4, straight_high);
  if (trip_count) {
    mask &= ~(1 << (trips[0] - 2));
    int first = high_card(mask);
    return pack(3, trips[0], first, high_card(mask));
  }
  if (pair_count >= 2) {
    mask &= ~((1 << (pairs[0] - 2)) | (1 << (pairs[1] - 2)));
    return pack(2, pairs[0], pairs[1], high_card(mask));
  }
  if (pair_count) {
    mask &= ~(1 << (pairs[0] - 2));
    int first = high_card(mask);
    int second = high_card(mask);
    return pack(1, pairs[0], first, second, high_card(mask));
  }
  return top_cards(0, mask);
}

#ifdef RIVERLINE_CUDA
bool cuda_rank(const std::uint8_t* cards, std::size_t count, std::uint32_t* scores);
#endif
}
