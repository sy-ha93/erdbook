# SQLite

SQLite를 다섯 번째 DBMS로 더한다. 내보내기 → 가져오기 → `ALTER` 초안의 차례로 나눴고 셋 다 된다([가져오기](./ddl-sqlite-import.md), [`ALTER`](./ddl-sqlite-alter.md)). 공통 규칙은 [`ddl-export.md`](./ddl-export.md)이고 여기에는 다른 것만 적는다. 코드는 `packages/core/src/ddl/dialects/sqlite.ts`다.

## 1. 되는 것과 아직인 것

| 것 | `sqlite` |
| --- | --- |
| DDL 내보내기(화면, `erdbook export ddl`, MCP `generate_ddl`) | 된다 |
| 엑셀 정의서, Mermaid의 물리 타입, 새 모델의 DBMS, 캔버스의 물리 타입 | 된다 |
| DDL 가져오기, DB와 합치기 | 된다([규칙](./ddl-sqlite-import.md)) |
| `ALTER` 초안, DBML | 아직이다. 고를 수 없다 |

## 2. 규칙

- **외래 키**: 만든 테이블에 외래 키를 더하는 문장이 없어 `CREATE TABLE` 안에 적는다. 뒤에 만들 테이블을 가리켜도 되고 서로 가리켜도 된다.
- **외래 키의 검사**: 연결마다 `PRAGMA foreign_keys = ON;`을 실행해야 한다. DDL에 넣지 않고 먼저 실행할 것으로 알린다(화면, CLI의 `note:`, MCP의 `prerequisites`).
- **스키마**: 없다. 이름을 빼고 쓰고 스키마마다 한 번 `schema-not-written` 경고를 낸다(`main`은 알리지 않는다). 그래서 다른 스키마의 같은 이름 둘은 `duplicate-name` 오류다. 연결된(`linked`) 스키마의 테이블을 가리키는 외래 키는 쓰지 않고 `foreign-key-not-written` 경고를 낸다. 이름만 남기면 다른 테이블을 가리킬 수 있다.
- **같은 이름**: 테이블과 인덱스가 한 무리다. 영문 대소문자를 가리지 않는다. `sqlite_`로 시작하는 테이블과 인덱스는 만들 수 없다(`identifier-not-allowed`). 제약의 이름은 겹쳐도 되지만 한 테이블 안에서는 다르게 둔다.
- **타입**: SQLite는 타입의 이름을 그대로 두고, 이름에 든 글자로 값을 어떻게 담을지 정한다. 길이와 자릿수는 검사하지 않는다.

  | 논리 타입 | SQLite | 주의 |
  | --- | --- | --- |
  | `string(n)` / `string` | `varchar(n)` / `text` | 길이를 검사하지 않는다 |
  | `integer`, `boolean` | `integer`, `boolean` | 참·거짓은 1·0이다 |
  | `decimal(p,s)` | `decimal(p,s)` | 부동소수점으로 담는다. p가 15를 넘으면 경고 |
  | `float` | `real` | |
  | `date`, `time(p)`, `datetime(p)` | 같은 이름 | 글로 넣은 값은 글로 담긴다. `20240101`처럼 숫자뿐인 글은 숫자가 된다(기본값이면 경고) |
  | `binary` | `blob` | |
  | `json` | `text` | `json`이라고 쓰면 `'1'`이 숫자가 된다 |
  | `uuid` | `char(36)` | |

- **자동 증가**: `integer` 기본 키 하나면 적지 않아도 번호가 생긴다. 지운 번호를 다시 쓰지 않으려면 `physical.types.sqlite`에 `integer autoincrement`라고 적는다. 기본 키 줄에 `AUTOINCREMENT`로 쓴다. 다른 타입이나 컬럼이 여럿인 키면 `unsupported-type` 오류다. FK 컬럼에서는 뗀다. 화면의 타입 칸에도 그대로 적을 수 있다.
- **기본값**: 식은 괄호로 싼다. SQLite가 받지 않는 식은 `default-refused` 경고를 낸다: 없는 함수(`now()`. 행을 넣을 때 실패한다. `CURRENT_TIMESTAMP`를 쓴다), `CURRENT_TIMESTAMP(3)`, `SYSDATE`나 컬럼 이름 같은 낱말, `::`(테이블을 만들 때 실패한다). `integer` 기본 키 하나의 기본값도 쓰이지 않으므로 알린다.
- **주석**: 주석을 다는 문장이 없다. 컬럼과 키의 정의 바로 뒤, 쉼표 앞에 `/* 주석 */`으로 쓴다. 테이블은 `(` 뒤, 인덱스는 `)` 앞이다. 이 글은 DB의 `sqlite_schema`에 남고, DB에서 `ALTER TABLE`로 컬럼을 더하거나 지워도 제 컬럼에 붙어 있다(쉼표 뒤의 `--`는 옆 컬럼으로 옮겨간다). 글 안의 `*/`은 `* /`이 된다.
- **참조 동작**: 다섯 가지가 모두 된다.

## 3. 결정

1. **타입의 이름을 사람이 아는 것으로 쓴다.** `TEXT`와 `NUMERIC`만 써도 되지만, 그러면 DDL에서 길이와 뜻이 사라지고 다시 가져올 수도 없다.
2. **방언이 말하는 성질**(`foreignKeysInTable`, `noSchemas`, `comparesClasses`, 함수 `typeProblem`)을 `DdlDialect`에 선택 항목으로 더했다. 적지 않은 방언은 전과 같다.

## 4. 확인

- `ddl/sqlite.test.ts`: SQLite가 Node에 들어 있어 단위 시험에서 실제로 실행한다. 예제의 카탈로그, 주석의 글, 자동 증가, 서로 가리키는 외래 키와 참조 동작, 기본값을 본다.
- 만들 때 363 테이블의 합성 스키마와 무작위로 바꾼 모델 114개를 실행했다.
- 기준 글: `core/src/ddl/golden/shop.sqlite.sql`.

## 5. 알려진 한계

- 적은 그대로 쓰는 타입(`physical.types.sqlite`)이 문법에 맞는지 보지 않는다. `enum('x')`이나 숫자가 셋인 타입은 SQLite가 거부한다.
- 컬럼은 테이블에 2,000개까지다. 보지 않는다.
- `STRICT`와 `WITHOUT ROWID`는 쓰지 않는다.
- 자동 증가 컬럼에 `COLLATE`를 함께 적으면(`integer collate nocase autoincrement`) 내보내지 못한다.
