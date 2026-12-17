export const defaultColours = ['#7028dc', '#007d72', '#bc5000', '#c31a83', '#0064d6', '#4f7800', '#cc252d', '#4a596d'];

export function normaliseColour(value) {
  return typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value) ? value.toLowerCase() : null;
}

function luminance([red, green, blue]) {
  const linear = channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

const whiteTextLimit = 1.05 / 4.5 - 0.05;
const rgb = colour => [1, 3, 5].map(index => parseInt(colour.slice(index, index + 2), 16));
const hex = channels => '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('');

export function readableColour(value) {
  const colour = normaliseColour(value) || defaultColours[0];
  const channels = rgb(colour);
  if (luminance(channels) <= whiteTextLimit) return { colour, ink: '#ffffff', accent: colour };

  // Keep the hue for outlines and icons while darkening it enough to read on white.
  let low = 0;
  let high = 255;
  const shade = factor => channels.map(channel => Math.floor(channel * factor / 255));
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (luminance(shade(middle)) <= whiteTextLimit) low = middle;
    else high = middle;
  }
  return { colour, ink: '#000000', accent: hex(shade(low)) };
}

export function suggestColour(used) {
  const unused = defaultColours.find(colour => !used.has(colour));
  if (unused) return unused;
  let value = 0x20638c;
  let next = '#' + value.toString(16).padStart(6, '0');
  while (used.has(next)) {
    value = (value + 0x9e3779) & 0xffffff;
    next = '#' + value.toString(16).padStart(6, '0');
  }
  return next;
}
