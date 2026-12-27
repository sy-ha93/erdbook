/** Oracle's other names of its types and what it fills in, as `DBMS_METADATA` writes them. */
const NAMES: readonly (readonly [RegExp, string])[] = [
  [
    /^(?:integer|int|smallint|(?:decimal|dec|numeric)\b(?!\())\b/,
    'number(*,0)',
  ],
  [/^(?:decimal|dec|numeric)\b/, 'number'],
  [/^(?:national char(?:acter)? varying|nchar varying)\b/, 'nvarchar2'],
  [/^national char(?:acter)?\b/, 'nchar'],
  [/^(?:varchar|character varying|char varying)\b/, 'varchar2'],
  [/^long varchar\b/, 'long'],
  [/^character\b/, 'char'],
  [/^double precision\b/, 'float(126)'],
  [/^real\b/, 'float(63)'],
  [/^float\b(?!\()/, 'float(126)'],
  [/^(n?char)\b(?!\()/, '$1(1)'],
  [/^timestamp\b(?!\()/, 'timestamp(6)'],
  [/^interval day\b(?!\()/, 'interval day(2)'],
  [/^(interval day\(\d\) to second)\b(?!\()/, '$1(6)'],
  [/^interval year\b(?!\()/, 'interval year(2)'],
  [/^urowid\b(?!\()/, 'urowid(4000)'],
  [/^(?:"sys"\.)?"xmltype"/, 'xmltype'],
];

const OPTION =
  /(?:start with|increment by|minvalue|maxvalue|cache) (?:-?\d+|limit value)|[a-z]+/g;

/**
 * An Oracle type as the server's own scripts say it: a model need not. Where
 * an identity column counts from is left out: those scripts say how far it
 * has come, not how it was made.
 */
export function wholeOracleType(given: string): string {
  if (/'|--|\/\*/.test(given)) return given;
  let text = given
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?([(),]) ?/g, '$1')
    .replace(/\)(?=\w)/g, ') ')
    .trim();
  for (const [pattern, name] of NAMES) text = text.replace(pattern, name);
  return text
    .replace(/^(number\(\d+),0\)/, '$1)')
    .replace(/^((?:var)?char2?\(\d+) byte\)/, '$1)')
    .replace(/\bas identity\((.*)\)$/, (_, options: string) => {
      const rest = (options.match(OPTION) ?? [])
        .filter((one) => !one.startsWith('start with'))
        .sort()
        .join(' ');
      return rest === '' ? 'as identity' : `as identity(${rest})`;
    })
    .replace(/\bgenerated as identity\b/, 'generated always as identity');
}
