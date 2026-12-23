const DECIMALS = { USD: 2, EUR: 2, GBP: 2 };

function roundHalfEven(value) {
  const floor = Math.floor(value);
  // Binary floats rarely land exactly on the half, so allow a little slack.
  if (Math.abs(value - floor - 0.5) < 1e-7) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

function decimalsFor(currency) {
  if (!Object.hasOwn(DECIMALS, currency)) {
    throw new RangeError(`unknown currency: ${currency}`);
  }
  return DECIMALS[currency];
}

export function toMinorUnits(amount, currency = "USD") {
  return roundHalfEven(amount * 10 ** decimalsFor(currency));
}

export function formatMoney(amount, currency = "USD") {
  const decimals = decimalsFor(currency);
  const value = toMinorUnits(amount, currency) / 10 ** decimals;
  return `${currency} ${value.toFixed(decimals)}`;
}
