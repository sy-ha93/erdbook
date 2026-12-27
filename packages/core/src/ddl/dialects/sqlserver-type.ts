/** What SQL Server takes when a type says no length, precision or scale. */
const TYPE_DEFAULTS: Readonly<Record<string, string>> = {
  binary: '1',
  char: '1',
  datetime2: '7',
  datetimeoffset: '7',
  decimal: '18,0',
  float: '53',
  nchar: '1',
  numeric: '18,0',
  nvarchar: '1',
  time: '7',
  varbinary: '1',
  varchar: '1',
};

/** Whether a SQL Server type counts by itself; a computed column may only name one that does. */
export const isIdentity = (type: string): boolean =>
  !/^\s*as\b/i.test(type) &&
  /\bidentity\b/i.test(type.replace(/'(?:[^']|'')*'/g, ''));

/** A SQL Server type with what the server fills in: its scripts write it, a model need not. */
export function wholeType(given: string): string {
  // `[bigint]` is `bigint`.
  const text = given.replace(/^\s*\[(\w+)\](?!\s*\.)/, '$1');
  if (/['"[]|--|\/\*/.test(text)) return text;
  const low = text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?([(),]) ?/g, '$1')
    .replace(/\)(?=\w)/g, ') ')
    .trim()
    .replace(/^integer\b/, 'int')
    .replace(/^dec\b/, 'decimal')
    .replace(/\bidentity\b(?!\()/, 'identity(1,1)');
  const [, name = '', size, rest = ''] =
    /^(\w+)(?:\(([^)]*)\))?(.*)$/.exec(low) ?? [];
  if (!Object.hasOwn(TYPE_DEFAULTS, name)) return low;
  const whole = TYPE_DEFAULTS[name]!;
  const full =
    whole === '18,0' && size !== undefined && !size.includes(',')
      ? `${size},0`
      : (size ?? whole);
  return `${name}(${full})${rest}`;
}
