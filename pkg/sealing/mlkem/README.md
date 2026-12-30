# mlkem-native

ML-KEM-768 (FIPS 203) in C, from [mlkem-native](https://github.com/pq-code-package/mlkem-native) v2.1.0
(`4d69d6b0358e678e3a694ea1bb8404a41770f68e`), under Apache-2.0, ISC or MIT as you choose (`LICENSE`). Its C is proved free
of memory and type errors with CBMC.

The files are unchanged. They are `LICENSE` and `mlkem/`, without the assembly for single processors (`src/native`,
`src/fips202/native`, `mlkem_native_asm.S`), so the same C is built for every system. `package.blood` beside this folder says
how: `blood build` compiles `mlkem_native.c` with the C compiler that it uses anyway, and links it into the program.
To take a newer version, copy the same files over these.
