package memoembedding

import (
	"fmt"
	"math/rand/v2"
	"os"
	"testing"
)

// BenchmarkRank measures one semantic search's scoring over every memo, at
// 768 numbers per embedding. Set MEMOS_BENCH_LARGE=1 to add a million memos,
// which needs about 3 GB of memory.
func BenchmarkRank(b *testing.B) {
	sizes := []int{10_000, 100_000}
	if os.Getenv("MEMOS_BENCH_LARGE") == "1" {
		sizes = append(sizes, 1_000_000)
	}
	const dimensions = 768
	random := rand.New(rand.NewPCG(1, 2))
	vector := func() []float32 {
		values := make([]float32, dimensions)
		for i := range values {
			values[i] = random.Float32() - 0.5
		}
		return normalize(values)
	}
	for _, size := range sizes {
		x := &index{identity: "m", vectors: make(map[int32][]float32, size)}
		candidates := make([]int32, size)
		for i := range size {
			x.vectors[int32(i+1)] = vector()
			candidates[i] = int32(i + 1)
		}
		query := vector()
		b.Run(fmt.Sprintf("memos=%d", size), func(b *testing.B) {
			for b.Loop() {
				x.rank("m", query, candidates, MinScore)
			}
		})
	}
}
