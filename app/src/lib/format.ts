/** A token amount in base units, shown with the mint's decimals and no rounding beyond them. */
export function formatUnits(amount: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/** Parse what the trader typed into base units; null if it is not a plain positive decimal. */
export function parseUnits(text: string, decimals: number): bigint | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const [, whole, fraction = ""] = match;
  if (fraction.length > decimals) return null;
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0"));
}

export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

export function formatEnd(endTime: number, nowSec: number): string {
  const when = new Date(endTime * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const left = endTime - nowSec;
  if (left <= 0) return `${when}, passed`;
  const hours = Math.floor(left / 3600);
  const minutes = Math.floor((left % 3600) / 60);
  return `${when}, in ${hours > 0 ? `${hours} h ` : ""}${minutes} min`;
}
