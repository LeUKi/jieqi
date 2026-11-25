// 一局里要用的随机数（悬赏抽哪条、盲盒中不中、分多少）：用这局开局承诺里的盐算，
// 下完公开盐以后，谁都能用开源代码重算一遍。rnd(盐, 用途, 第几个) 是 [0, 1) 里的数。
export function rnd(salt: string, label: string, i: number): number {
  const h = new Bun.CryptoHasher("sha256").update(`${salt}|${label}|${i}`).digest();
  // 取前 6 个字节（48 位），除以 2^48
  let v = 0;
  for (let k = 0; k < 6; k++) v = v * 256 + h[k];
  return v / 2 ** 48;
}
