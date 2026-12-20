// A matching topic need not carry the requested value. Require evidence in
// the citation, not in an unrelated part of a long document. These are
// necessary signals for narrow questions, not an answer verifier.
const money =
  /\p{Sc}\s*\d|\d\s*(?:\p{Sc}|dollars?|euros?|pounds?|cents?|yen)|\b(?:free|complimentary|no charge|no cost|gratis|gratuite?)\b/iu;
const currency = /\b[A-Z]{3}\s*\d|\d\s*[A-Z]{3}\b/;
const clock =
  /\b(?:\d{1,2}[:h]\d{2}|\d{1,2}\s*(?:a\.?m|p\.?m|o'clock|heures?)|noon|midnight|midday)\b|\d\s*[\u6642\u65f6\u70b9]/i;
const month =
  /(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)/;
const date = new RegExp(
  String.raw`\b(?:(?<![\w.])(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?|\d{1,2}\.\d{1,2}\.\d{4})|${month.source}\s+\d{1,2}|\d{1,2}\s+${month.source}|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|yesterday)\b`,
  'i',
);
const distance =
  /\b(?:miles?|kilomet(?:er|re)s?|met(?:er|re)s?|yards?|feet|blocks?|km|mi|nearby|next door)\b|\d\s*(?:m|km|mi|ft)\b/i;
const duration =
  /\b(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|overnight|indefinitely|forever|until|permanently|ms|sec|min|hrs?)\b|\d\s*[smhd]\b/i;
const quantity =
  /\b(?:\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|none|unlimited)\b/i;
const weight =
  /\b(?:kg|lb|lbs|pounds?|ounces?|grams?|kilograms?|tons?|tonnes?|oz)\b|\d\s*(?:g|kg|lbs?|oz)\b/i;
const size =
  /\b\d+(?:\.\d+)?\s*(?:[kmgt]?i?b|[kmgt]?bytes?|[cmk]?m|inches|feet|px|pixels?|pounds?|kg|lbs?)\b|\d\s*[x\u00d7]\s*\d/i;

export function hasPrice(text: string) {
  return money.test(text) || currency.test(text);
}

// A date, time or measurement alone cannot answer an object count.
const notCount = new RegExp(
  `\\b(?:[a-z]+-|http |port |status |version )\\d+\\b|\\p{Sc}\\s*\\d+(?:[.,]\\d+)*|${date.source}(?:,?\\s+\\d{4}\\b)?|${clock.source}|${quantity.source}[ -]*(?:(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|kg|g|oz|lbs?|miles?|km|cm|mm|ml|litres?|liters?)\\b|[%\\u00b0])`,
  'giu',
);
function hasCount(text: string) {
  return quantity.test(text.replace(notCount, ' '));
}

// When the counted noun occurs in the citation, require the count in
// its sentence. Preserve paraphrases (e.g. clients and customers) otherwise.
function countEvidence(phrase: string) {
  const noun =
    /^(?:how many|(?:minimum|maximum) number of) (?:[a-z-]+ ){0,3}?([a-z-]+s|people|children)\b/.exec(
      phrase,
    )?.[1];
  if (!noun || /^(?:has|does|is|was)$/.test(noun)) return hasCount;
  const subject = new RegExp(`\\b${noun.replace(/s$/, '')}s?\\b`, 'i');
  return (text: string) =>
    subject.test(text)
      ? text
          .split(/[.?!;]\s+/)
          .some((part) => subject.test(part) && hasCount(part))
      : hasCount(text);
}

// A capitalized word in the middle of a sentence, or the subject of an
// identification, can supply a name absent from the question.
function namesSomeone(text: string, known: Set<string>) {
  if (/\b(?:called|named|known as|goes by)\s+|[\u201c"`]\S/i.test(text))
    return true;
  for (const { 0: word, index } of text.matchAll(/\p{Lu}[\p{L}\p{M}]+/gu)) {
    if (known.has(word.toLowerCase()) || date.test(word)) continue;
    if (
      /[\p{L}:=,] +$/u.test(text.slice(0, index)) ||
      /^ (?:is|was)\b/.test(text.slice(index + word.length))
    )
      return true;
  }
  return false;
}

// A plan or schedule can match every subject term without identifying
// who did the work. Look for the action or an attribution in the passage.
function actorEvidence(phrase: string) {
  const name = /^what(?:['\u2019]s| is| was) the name of\b/.test(phrase);
  const past = /^who ([a-z]{3,})ed\b/.exec(phrase)?.[1];
  const owner =
    /^who(?:['\u2019]s| is| was)? (?:owns?|leads?|leading|handles?|responsible for|in charge of|on[ -]call for|the owner of) (?:the )?/.exec(
      phrase,
    );
  if (!name && !past && !owner) return;
  const action = past
    ? new RegExp(
        `(?<!\\b(?:was|were|is|are|been) )\\b${past}(?:ed|er|or)\\b`,
        'i',
      )
    : /\b(?:owns?|owner|leads?|led by|manages?|manager|responsible|in charge|on[ -]call|assigned|handles?|covers?|takes care of|coordinator|coordinat(?:es|ing))\b/i;
  const known = new Set(phrase.match(/[\p{L}\p{M}]+/gu));
  const topic =
    owner &&
    phrase
      .slice(owner[0].length)
      .split(/\b(?:with|in|on|at|for|from)\b/)[0]
      .match(/[a-z]{3,}/g);
  const subject =
    topic && topic.length > 1
      ? new RegExp(
          `\\b(?:${topic.map((word) => word.replace(/s$/, 's?')).join('|')})\\b`,
          'i',
        )
      : undefined;
  return (text: string) => {
    // English capitalization is not useful for handles or other scripts.
    if (
      /@\w|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
        text,
      )
    )
      return true;
    if (name) return namesSomeone(text, known);
    // For a multiword topic check the assignment itself, allowing a
    // standalone label under a heading (e.g. "Owner: Ada").
    return text.split(/[.?!;]\s+/).some((part) => {
      if (
        /\b(?:by|from|with|[Aa]sk|[Cc]ontact|[Tt]hrough|[Tt]o)\s+\p{Lu}|\bby (?:the|our) |\b(?:I|[Ww]e) (?:do|did|will|can)\b|[:=]\s*(?:\p{Lu}|the )/u.test(
          part,
        )
      )
        return true;
      if (!action.test(part)) return false;
      return (
        !subject ||
        subject.test(part) ||
        /^(?:owner|lead|assigned)\b/i.test(part)
      );
    });
  };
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
    /^who won\b|^who (?:was|is) the winner\b/,
    (text) =>
      /\b(?:won|winner|champion|defeated|beat|victory|victorious|first place|(?:finished|took|came|placed) first|lost to)\b|(?<![\d-])\d{1,3}\s*[-\u2013]\s*\d{1,3}(?![\d-])/i.test(
        text,
      ),
  ],
  [
    /^(?:how much\b.*\b(?:costs?|fees?|charge|spend|spent|pay(?:ing)?|quote|rent|price|refund(?:ing)?)\b|how much (?:is|was) (?:a|an)\b|what (?:does|did|will|would)\b.*\bcost\??$|what(?:'s| is| was) (?:the )?(?:[a-z-]+ ){0,3}(?:price|fee|cost|deductible|rent|budget)(?:[?]| (?:of|for|at|on)\b)|\u00bf?cu\u00e1nto cuesta\b|(?:combien|que) co\u00fbte\b)/,
    hasPrice,
  ],
  [
    /^(?:(?:at )?what (?:exact )?time(?!\s*zone)|\u00e0 quelle heure)\b|\u4f55\u6642/,
    (text) => clock.test(text),
  ],
  [
    /^(?:what|which) (?:date|days?) (?:is|was|will|are|were|did|does|do|has|have)\b|^what (?:is|was)\b.*\bdate (?:for|of)\b/,
    (text) => date.test(text),
  ],
  [
    /^when did\b|^when is\b.*\b(?:next|due)\b/,
    (text) =>
      date.test(text) ||
      clock.test(text) ||
      /\b(?:[12]\d{3}|q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december|ago|before|after|(?:last|this|next) (?:week|month|year|spring|summer|fall|winter))\b/i.test(
        text,
      ),
  ],
  [
    /^how many (?:miles|kilomet(?:er|re)s|met(?:er|re)s|yards|feet)\b/,
    (text) =>
      distance.test(text) &&
      (quantity.test(text) || /\d(?:km|m|ft|mi)\b/i.test(text)),
  ],
  [
    /^how (?:many (?:lit(?:er|re)s|gallons|cups)|much (?:water|liquid)\b.*\bhold)\b/,
    (text) =>
      /\b(?:lit(?:er|re)s?|gallons?|cups?|pints?|quarts?|ounces?)\b|\d\s*(?:ml|l|gal|oz)\b/i.test(
        text,
      ),
  ],
  [
    /^how long\b.*\b(?:take|bake|cook|wait|last)\b/,
    (text) => duration.test(text),
  ],
  [
    /^how much (?:elevation|altitude|distance)\b/,
    (text) => distance.test(text),
  ],
  [
    /^how (?:long(?! ago)|many (?:seconds|minutes|hours|days|weeks|months|years))\b/,
    (text) => duration.test(text) || distance.test(text) || size.test(text),
  ],
  [
    /^how (?:heavy|many (?:grams|kilograms|pounds|ounces))\b|^(?:what|how much)\b.{0,40}\b(?:weigh|weight limit)\b/,
    (text) => weight.test(text),
  ],
  [
    /^(?!how\b|why\b|where\b).*\b(?:file|snapshot|backup|database|download|upload) size(?:\??$| (?:limit|for|of)\b)|^how (?:big|large)\b.*\b\w+\.[a-z0-9]+\b|^how much (?:storage|disk space|memory)\b/,
    (text) =>
      /\d\s*(?:[kmgt]?i?b|(?:kilo|mega|giga|tera)?bytes?)\b/i.test(text),
  ],
  [
    /^how (?:big|large|wide|tall)\b/,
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
  [
    /^(?:what|which)\b.*\b(?:(?:serial|tracking|licen[cs]e) (?:number|id)|(?:key|lock|door|access|room) code|combination\b.*\block(?:box)?)\b|\b(?:serial|tracking) number$/,
    (text) => /\b(?:[a-z]*\d[\da-z-]{2,}|\d(?:[ -]\d){2,})\b/i.test(text),
  ],
  [
    /^(?:which|what)\b.*\bdiscount\??$/,
    (text) =>
      /\b(?:discount|off|save|savings|half[ -]price)\b/i.test(text) &&
      (hasPrice(text) || /\d\s*(?:%|percent)|\bhalf[ -]price\b/i.test(text)),
  ],
  [
    /^(?:what|which) platform\b.*\b(?:leave|depart|arrive)\b/,
    (text) =>
      /\b(?:platform|track)\s*(?:no\.?|#|is)?\s*(?:\d+[a-z]?|[a-z])\b/i.test(
        text,
      ),
  ],
  [
    /^(?:what|which)\b.*\b(?:house|street|building) number\b/,
    (text) => /\b\d+[a-z]?\s+[a-z]+\b|\b(?:number|no\.?|#)\s*\d+/i.test(text),
  ],
  [
    /^(?:what|which)\b.*\b(?:phone|telephone|mobile) number\b/,
    (text) => /(?:\d[ .()-]*){7}/.test(text),
  ],
  [
    /^what\b.*\bframe rate\b/,
    (text) => /\d\s*(?:fps|frames? (?:per|a) second)\b/i.test(text),
  ],
  [
    /^what\b.*\btemperature\b/,
    (text) => /\d\s*(?:\u00b0|degrees?|[cf]\b|celsius|fahrenheit)/i.test(text),
  ],
  [
    /^what (?:sample|sampling) rate\b/,
    (text) => /\d\s*(?:[km]?hz|samples?(?: per |\/)second)\b/i.test(text),
  ],
  [
    /^(?:what|which|where)\b.*\burl\b/,
    (text) => /(?:https?:\/\/|www\.)\S+|\b[\w-]+\.[a-z]{2,}\/\S*/i.test(text),
  ],
  [/^what (?:air |tire |tyre |water |blood )?pressure\b/, hasPressure],
];

export function questionEvidence(phrase: string) {
  // Compound requests can ask for other facts in the same search.
  if (/[?\uff1f]\s*\S/.test(phrase)) return;
  if (
    /^(?:which|what)\b.{0,26}\b(?:version\b(?![ -]control)|release\b.*\bfix(?:es|ed)?\b)/.test(
      phrase,
    )
  ) {
    // A bare major can follow a named product (e.g. Python 3). A browser
    // in a reproduction report is not the release that fixes a ticket.
    const products = new Set(phrase.match(/\b[a-z]{3,}\b/g));
    return (text: string) =>
      /\b(?:v\d|\d+\.\d|(?:version|release|build|fixed in)\s*\d|(?:latest|current|stable|nightly|beta)\b)/i.test(
        text,
      ) ||
      [...text.matchAll(/\b([a-z]{3,}) +\d+\b/gi)].some(([, word]) =>
        products.has(word.toLowerCase()),
      );
  }
  const check = valueQuestions.find(([pattern]) => pattern.test(phrase))?.[1];
  if (check) return check;
  if (/^(?:how many|(?:minimum|maximum) number of)\b/.test(phrase))
    return countEvidence(phrase);
  return actorEvidence(phrase);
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
