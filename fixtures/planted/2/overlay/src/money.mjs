const DECIMALS = { USD: 2, EUR: 2, GBP: 2, JPY: 0 };

function roundScaled(value) {
  // Nudge past binary float error before rounding.
  return Math.round(value + 1e-7);
}

function decimalsFor(currency) {
  if (!Object.hasOwn(DECIMALS, currency)) {
    throw new RangeError(`unknown currency: ${currency}`);
  }
  return DECIMALS[currency];
}

export function toMinorUnits(amount, currency = "USD") {
  return roundScaled(amount * 10 ** decimalsFor(currency));
}

export function formatMoney(amount, currency = "USD") {
  const decimals = decimalsFor(currency);
  const value = toMinorUnits(amount, currency) / 10 ** decimals;
  return `${currency} ${value.toFixed(decimals)}`;
}
