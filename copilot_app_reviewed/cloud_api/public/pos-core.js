export function calculatePosTotals(cartEntries, menuItems, discountValue, receivedValue) {
  const menuById = new Map(menuItems.map(item => [item.id, item]));
  let subtotal = 0;
  let validLines = cartEntries.length > 0;
  for (const [menuItemId, quantity] of cartEntries) {
    const item = menuById.get(menuItemId);
    const price = Number(item?.price_ks);
    if (!item || !Number.isSafeInteger(price) || price < 0 ||
        !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
      validLines = false;
      continue;
    }
    subtotal += price * quantity;
  }
  const discount = Number(discountValue);
  const received = Number(receivedValue);
  const validDiscount = Number.isSafeInteger(discount) && discount >= 0 &&
    discount <= subtotal && discount <= 1_000_000_000;
  const validReceived = Number.isSafeInteger(received) && received >= 0 &&
    received <= 1_000_000_000;
  const safeSubtotal = Number.isSafeInteger(subtotal);
  const total = safeSubtotal && validDiscount ? subtotal - discount : 0;
  const due = validReceived ? Math.max(0, total - received) : total;
  const change = validReceived ? Math.max(0, received - total) : 0;
  return { subtotal, discount, received, total, due, change,
    valid: validLines && safeSubtotal && validDiscount && validReceived };
}
