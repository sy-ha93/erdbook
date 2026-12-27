import type { AlterWarning } from '@erdbook/core';

/** A warning of the `ALTER` draft in Korean (`docs/specs/ddl-alter.md` FR-04). */
export function alterWarningText(warning: AlterWarning): string {
  const { code, table, name = '', from = '', to = '' } = warning;
  const at = name === '' ? table : `${table}.${name}`;
  switch (code) {
    case 'drop-table':
      return `${table}: 모델에 없는 테이블입니다. 지우면 데이터가 사라져 DROP을 주석으로 두었습니다`;
    case 'drop-column':
      return `${at}: 모델에 없는 컬럼입니다. 지우면 데이터가 사라져 DROP을 주석으로 두었습니다`;
    case 'kept-not-null':
      return `${at}: 기본값이 없는 NOT NULL이라, 지우기 전까지 새 행에 값을 넣어야 합니다`;
    case 'add-not-null':
      return `${at}: 기본값이 없는 새 NOT NULL 컬럼입니다. 행이 있으면 실패하거나 0이나 빈 값이 들어갑니다`;
    case 'set-not-null':
      return `${at}: NOT NULL이 됩니다. 값이 없는 행이 있으면 실패합니다`;
    case 'length-reduced':
      return `${at}: ${from}에서 ${to}(으)로 줄어듭니다. 넘치는 값이 있으면 실패하거나 잘립니다`;
    case 'values-cut':
      return `${at}: ${from}에서 ${to}(으)로 바뀝니다. 오류 없이 값이 반올림되거나 일부가 사라집니다`;
    case 'time-zone':
      return `${at}: ${from}에서 ${to}(으)로 바뀝니다. 실행하는 세션의 시간대로 읽거나 쓰므로, 세션의 시간대를 먼저 확인하세요${/^datetime\b/i.test(from) ? '. 1970년~2038년 밖의 값이 있으면 실패합니다' : ''}`;
    case 'zeros-added':
      return `${at}: ${from}에서 ${to}(으)로 길어집니다. 있는 값의 오른쪽에 0이 붙습니다`;
    case 'converted':
      return `${at}: ${from}에서 ${to}(으)로 바뀝니다. 오류 없이 모양이 바뀌거나 일부가 사라지는 값이 있고, 바꿀 수 없는 값이 있으면 실패합니다`;
    case 'needs-empty':
      return `${at}: ${from}에서 ${to}(으)로 바뀝니다. 이 DBMS는 컬럼에 값이 하나라도 있으면 거부합니다. 값이 있으면 새 컬럼을 만들어 옮기세요`;
    case 'type-changed':
      return `${at}: ${from}에서 ${to}(으)로 바뀝니다. 바꿀 수 없는 값이 있으면 실패합니다`;
    case 'add-unique':
      return `${table}: ${name}이(가) 새로 생깁니다. 같은 값을 가진 행이 있으면 실패합니다`;
    case 'add-foreign-key':
      return `${table}: 외래 키 ${name}이(가) 새로 생깁니다. 부모가 없는 행이 있으면 실패합니다`;
    case 'auto-increment':
      return `${at}: ${from}에서 ${to}(으)로 바뀝니다. 번호를 무엇이 만들고 어디서 이어지는지 확인하세요`;
    case 'key-comment':
      return `${at}: 인덱스의 주석만 바뀝니다. MySQL은 주석을 고치려면 인덱스를 다시 만들어야 해서 문장을 주석으로 두었습니다`;
    case 'not-altered':
      return from === ''
        ? `${at}: IDENTITY 없이 더합니다. 없어질 IDENTITY 컬럼이 아직 테이블에 있습니다`
        : `${at}: ${from}에서 ${to}(으)로 바꾸지 못해 그대로 두었습니다. DBMS가 그렇게 고치지 않거나, 외래 키로 이어진 컬럼이 그대로 남기 때문입니다. 컬럼이나 테이블을 새로 만들어 옮기세요`;
    case 'key-not-made':
      return `${at}: 만들지 않았습니다. 이 키의 컬럼을 바꾸지 못했습니다`;
    case 'table-not-moved':
      return `${from}: 스키마가 바뀌어 ${to}(으)로 옮겨야 하지만, 이 DBMS는 테이블을 다른 스키마로 옮기지 못합니다. 빈 테이블을 새로 만듭니다. 외래 키를 달기 전에 행을 옮기세요`;
    case 'name-in-use':
      return `${at}: 다른 것이 이 이름을 씁니다. 없어질 것의 이름을 ${to}(으)로 바꿔 두었습니다`;
    case 'prerequisite':
      return `${name}: DB에 먼저 있어야 하는 스키마나 타입입니다. 초안은 만들지 않습니다`;
  }
}
