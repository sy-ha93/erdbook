/** Oracle's other names of its types, as `DBMS_METADATA` writes them. */
const NAMES: readonly (readonly [RegExp, string])[] = [
  [/^(?:integer|int|smallint)\b/, 'number(*,0)'],
  [/^(?:decimal|dec|numeric)\b/, 'number'],
  [/^(?:varchar|character varying|char varying)\b/, 'varchar2'],
  [/^character\b/, 'char'],
  [/^double precision\b/, 'float(126)'],
  [/^real\b/, 'float(63)'],
  [/^float\b(?!\()/, 'float(126)'],
  [/^char\b(?!\()/, 'char(1)'],
  [/^timestamp\b(?!\()/, 'timestamp(6)'],
  [/^"sys"\."xmltype"/, 'xmltype'],
];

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
      const rest = options
        .replace(/\bstart with (?:-?\d+|limit value)\b/, '')
        .replace(/\s+/g, ' ')
        .trim();
      return rest === '' ? 'as identity' : `as identity(${rest})`;
    })
    .replace(/\bgenerated as identity\b/, 'generated always as identity');
}
