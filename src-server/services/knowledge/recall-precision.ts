// A matching topic need not carry the requested value. Require evidence in
// the citation, not in an unrelated part of a long document. These are
// necessary signals for narrow questions, not an answer verifier.
const money =
  /\p{Sc}\s*\d|\d\s*(?:\p{Sc}|dollars?|euros?|pounds?|cents?|yen)|\b(?:free|complimentary|no charge|no cost|gratis|gratuite?)\b/iu;
const currency = /\b[A-Z]{3}\s*\d|\d\s*[A-Z]{3}\b/;
const clock =
  /\b(?:\d{1,2}[:h]\d{2}|\d{1,2}\s*(?:a\.?m|p\.?m|o'clock|heures?)|noon|midnight|midday)\b|\d\s*[\u6642\u65f6\u70b9]/i;
const date =
  /\b(?:(?<![\w.])(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?|\d{1,2}\.\d{1,2}\.\d{4})|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{1,2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|yesterday)\b/i;
const distance =
  /\b(?:miles?|kilomet(?:er|re)s?|met(?:er|re)s?|yards?|feet|blocks?|km|mi|nearby|next door)\b|\d\s*(?:m|km|mi|ft)\b/i;
const duration =
  /\b(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|overnight|indefinitely|forever|until|permanently|ms|sec|min|hrs?)\b|\d\s*[smhd]\b/i;
const quantity =
  /\b(?:\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|none|unlimited)\b/i;
const weight =
  /\b(?:kg|lb|lbs|pounds?|ounces?|grams?|kilograms?|tons?|tonnes?|oz)\b|\d\s*(?:g|kg|lbs?|oz)\b/i;
const size =
  /\b\d+(?:\.\d+)?\s*(?:[kmgt]?i?b|[kmgt]?bytes?|[cmk]?m|inches|feet|px|pixels?|pounds?|kg|lbs?)\b|\d\s*[x\u00d7]\s*\d/i;

export function hasPrice(text: string) {
  return money.test(text) || currency.test(text);
}

// A time, date or duration alone is not evidence of an object count.
function hasCount(text: string) {
  return quantity.test(
    text.replace(
      /\b\d{1,2}:\d{2}\b|\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d+\s*(?:minutes?|hours?|days?|weeks?|months?|years?)\b/gi,
      ' ',
    ),
  );
}

// A specific unit can reinforce a single subject match, as in "tires"
// next to "32 psi". A bare number or time is too common to do this.
function hasPressure(text: string) {
  return /\d\s*(?:psi|[kmh]?pa|bars?|atm|mmhg)\b|\d{2,3}\/\d{2,3}\b/i.test(
    text,
  );
}

function hasPixels(text: string) {
  return /\d\s*(?:x|\u00d7|by)\s*\d|\d+\s*(?:px|pixels?)\b/i.test(text);
}

export function asksForSpecificUnit(
  check: ReturnType<typeof questionEvidence>,
) {
  return check === hasPressure || check === hasPixels;
}

const valueQuestions: [RegExp, (text: string) => boolean][] = [
  [
    /^(?:how much\b.*\b(?:costs?|fees?|charge|pay(?:ing)?|quote|rent|price|refund(?:ing)?)\b|what(?:'s| is) (?:the )?(?:[a-z-]+ ){0,3}(?:price|fee|cost|deductible|rent|budget)(?:[?]| (?:of|for|at|on)\b)|\u00bf?cu\u00e1nto cuesta\b|(?:combien|que) co\u00fbte\b)/,
    hasPrice,
  ],
  [
    /^(?:(?:at )?what (?:exact )?time(?!\s*zone)|\u00e0 quelle heure)\b|\u4f55\u6642/,
    (text) => clock.test(text),
  ],
  [
    /^(?:what|which) date (?:is|was|will|are|were|did|does|do|has|have)\b/,
    (text) => date.test(text),
  ],
  [
    /^how (?:long(?! ago)|many (?:seconds|minutes|hours|days|weeks|months|years))\b/,
    (text) => duration.test(text) || distance.test(text) || size.test(text),
  ],
  [
    /^how heavy\b|^what\b.{0,32}\b(?:weigh|weight limit)\b/,
    (text) => weight.test(text),
  ],
  [
    /^how (?:big|large|wide|tall)\b|^what\b.{0,28}\bfile size\b/,
    (text) => size.test(text) || hasCount(text),
  ],
  [/\b(?:size|dimensions|resolution) in pixels\b/, hasPixels],
  [
    /^what\b.{0,24}\bdimensions\b/,
    (text) => hasPixels(text) || /\d+\s*(?:[cmk]?m|inches|feet)\b/i.test(text),
  ],
  [
    /^how far (?:is|are|was|were|do|does|did|from)\b/,
    (text) => distance.test(text) || duration.test(text),
  ],
  [/^how many\b/, hasCount],
  [
    /^(?:what|which|where)\b.*\burl\b/,
    (text) => /(?:https?:\/\/|www\.)\S+|\b[\w-]+\.[a-z]{2,}\/\S*/i.test(text),
  ],
  [/^what (?:air |tire |tyre |water |blood )?pressure\b/, hasPressure],
  [
    /^(?:which|what)\b.{0,26}\bversion\b(?![ -]control)/,
    (text) => /\d|\b(?:latest|current|stable|nightly|beta)\b/i.test(text),
  ],
];

export function questionEvidence(phrase: string) {
  // Compound requests can ask for other facts in the same search.
  if (/[?\uff1f]\s*\S/.test(phrase)) return;
  return valueQuestions.find(([pattern]) => pattern.test(phrase))?.[1];
}

// An explicit time constrains the citation even if the author used another
// clock convention. Do not interpret unrelated numbers as a clock.
export function clockConstraint(phrase: string) {
  const match = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\b/.exec(phrase);
  if (!match) return;
  const [, hour, minute = '00', period] = match;
  const h = (Number(hour) % 12) + (period === 'p' ? 12 : 0);
  const twelve = `0?${Number(hour)}${minute === '00' ? '(?::00)?' : `:${minute}`}\\s*${period}\\.?m`;
  const twentyFour = `${h < 10 ? '0?' : ''}${h}:${minute}(?!\\s*[ap]\\.?m)`;
  return {
    numbers: [hour, minute],
    pattern: new RegExp(`\\b(?:${twelve}|${twentyFour})\\b`, 'i'),
  };
}
