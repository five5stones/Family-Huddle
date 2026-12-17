const trolleyLifetime = 12 * 60 * 60 * 1000;

export function trolleyExpiry(item) {
  const checkedAt = Date.parse(item.checkedAt);
  return item.checked && Number.isFinite(checkedAt) ? checkedAt + trolleyLifetime : Infinity;
}
