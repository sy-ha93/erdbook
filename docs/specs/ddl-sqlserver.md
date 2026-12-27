# SQL Server

SQL Server를 세 번째 DBMS로 더한다(사용자 결정, 2026-12-27). 내보내기 → 가져오기 → `ALTER` 초안의 차례로 나누고 단계마다 실제 서버에 넣어 본다. 셋 다 됐다. 가져오기의 규칙은 [`ddl-sqlserver-import.md`](./ddl-sqlserver-import.md), `ALTER` 초안의 규칙은 [`ddl-sqlserver-alter.md`](./ddl-sqlserver-alter.md)에 있다.

## 1. 되는 것과 아직인 것

| 것 | `sqlserver` |
| --- | --- |
| DDL 내보내기(화면, `erdbook export ddl`, MCP `generate_ddl`) | 된다 |
| 엑셀 정의서, Mermaid의 물리 타입, 새 모델의 DBMS, 캔버스의 물리 타입 | 된다 |
| DDL 가져오기(화면, `erdbook import ddl`), DB와 합치기 | 된다 |
| `ALTER` 초안(화면, `erdbook export alter`, `erdbook report`) | 된다 |
| DBML | 아직이다. 고를 수 없다 |

- `targets`의 첫 DBMS가 SQL Server뿐인 모델에서 DBML은 PostgreSQL이 기본이다.
- 기준은 SQL Server 2022(16.0)이고, 다른 버전과 Azure SQL에서는 돌려 보지 않았다.

## 2. 내보내기의 규칙

공통 규칙은 `ddl-export.md`이고 여기에는 다른 것만 적는다.

- **이름**: `[이름]`(`]`는 `]]`). 스키마가 없는 테이블은 `[dbo]`를 적는다. 주석을 다는 프로시저가 스키마 이름을 요구하기 때문이다. `dbo` 밖의 스키마는 만들지 않고 먼저 실행할 문장을 알려 준다(`ddlPrerequisites`).
- **이름의 한도**: 128자(UTF-16 단위). `#`로 시작하는 테이블(임시 테이블이 된다)과 제약(거부된다)은 `identifier-not-allowed`다.
- **같은 이름**: 테이블, PK, UNIQUE, FK가 스키마 안에서 이름을 나눠 쓴다. 인덱스는 테이블 안에서 PK·UNIQUE와 나눠 쓴다. 흔한 정렬(`…_CI_AS`)을 따라 대소문자, 전각과 반각, 히라가나와 가타카나, 끝의 공백, `ß`와 `ss` 같은 글자를 구분하지 않는다. 스키마가 없는 테이블은 `dbo`의 것이므로 `dbo`에 같은 이름이 있으면 경고가 아니라 `duplicate-name` 오류다. `sys`와 `INFORMATION_SCHEMA`는 쓸 수 없다.
- **타입**:

  | 논리 타입 | SQL Server | 한도 |
  | --- | --- | --- |
  | `string(n)` / `string` | `nvarchar(n)` / `nvarchar(max)` | 4,000을 넘으면 `nvarchar(max)`와 경고 |
  | `integer`, `boolean`, `uuid` | `int`, `bit`, `uniqueidentifier` | |
  | `decimal(p,s)` / `decimal` | `decimal(p,s)` / `decimal`과 경고(`decimal(18,0)`이 된다) | p는 38, s는 p까지 |
  | `float(p)` / `float` | `float(p)` / `float` | 53 |
  | `date`, `time(p)`, `datetime(p)` | `date`, `time(p)`, `datetime2(p)` | 7 |
  | `binary(n)` / `binary` | `varbinary(n)` / `varbinary(max)` | 8,000을 넘으면 `varbinary(max)`와 경고 |
  | `json` | `nvarchar(max)` | 내용이 JSON인지는 DB가 보지 않는다 |

  `(max)`인 타입은 키에 넣을 수 없다(`key-type`).
- **NULL**: 세션 설정이 기본을 정하므로 `NULL`도 적는다. `IDENTITY`나 `NULL`이 든 날것 타입 뒤에는 적지 않는다.
- **자동 증가**: `physical.types.sqlserver`에 `bigint IDENTITY(1,1)`처럼 적는다. FK 컬럼에서는 `IDENTITY`를 뗀다. `rowversion`을 참조하는 FK는 같은 타입이어야만 받아들여져 그대로 두고 `identity-on-foreign-key` 경고를 낸다(값을 서버가 만들어 쓸모가 없다).
- **기본값**: 글은 `N'…'`, 참·거짓은 1·0, 식은 괄호로 싼다. 이진 타입의 글 기본값은 UTF-8 바이트의 `0x…`이다(글을 이진으로 저절로 바꾸지 않는다).
- **역슬래시와 줄바꿈**: T-SQL은 글 안의 역슬래시와 바로 뒤 줄바꿈을 지운다. 주석에서는 둘을 겹쳐 적고, 기본값에서는 그 사이에서 글을 나눠 `+`로 잇는다(서버가 기본값의 글을 저장해 두고 다시 읽는다). 이은 글이 4,000자에서 잘리지 않게 첫 조각을 `nvarchar(max)`로 바꾼다.
- **주석**: `sys.sp_addextendedproperty`의 `MS_Description`. 한도는 3,750자(UTF-16 단위)다.
- **UNIQUE와 NULL**: SQL Server의 UNIQUE에는 NULL인 행이 하나만 들어간다. NULL을 허용하는 컬럼이 든 유일 키마다 `nullable-unique-key` 경고를 낸다.
- **참조 동작**: `RESTRICT`가 없어 `NO ACTION`으로 적는다. `SET DEFAULT`는 NOT NULL이고 기본값이 없는 컬럼에서 서버가 거부하므로 `unsupported-action` 오류다.
- **연쇄 경로**: SQL Server는 삭제나 수정이 한 테이블에 두 길로 이르는 외래 키를 거부한다(오류 1785). FK를 글의 차례대로 놓으며 둘째 길을 만드는 동작을 `NO ACTION`으로 적고 `referential-action-limited` 경고를 낸다. 삭제를 수정보다 먼저 남긴다. 자기 참조의 연쇄도 여기 걸린다.
  - 규칙(`core/src/ddl/cascades.ts`): 어느 테이블에서든 삭제나 수정이 시작돼 같은 테이블에 두 번 이르면(시작한 테이블 포함) 안 된다. `CASCADE` 삭제는 삭제로, `SET NULL`·`SET DEFAULT`는 수정으로 이어진다.

- **타입 칸**(화면): 대상에 `sqlserver`가 있으면 `bigint`, `nvarchar(50)`, `datetime2`처럼 그 DBMS의 타입도 읽는다. 논리 타입만으로 다른 타입이 되면 적은 글을 `physical.types.sqlserver`에 남긴다. 다른 DBMS도 대상이고 거기서는 논리 타입으로 충분하면(`varchar(50)`) 남기지 않는다.

## 3. 결정

1. **둘째 길은 오류가 아니라 경고와 `NO ACTION`이다.** 여러 DBMS를 겨냥한 모델에서 흔하고, 오류면 모델을 고쳐야 DDL이 나온다. 무엇이 빠졌는지는 관계마다 알린다.
2. **UNIQUE를 NULL을 뺀 필터 인덱스로 바꾸지 않는다.** 필터 인덱스는 외래 키가 참조할 수 없고, `QUOTED_IDENTIFIER`가 꺼진 접속(`sqlcmd`의 기본)에서 만들기와 쓰기가 실패한다. 대신 경고한다.
3. **기본값 제약의 이름을 적지 않는다.** 서버가 짓는다. `ALTER` 초안은 카탈로그에서 이름을 찾는다.
4. **방언이 말하는 성질**(`singleCascadePath`, `singleNullInUnique`, `setDefaultNeedsDefault`, `defaultSchema`, 주석 한도의 `unit`)을 `DdlDialect`에 선택 항목으로 더했다. 적지 않은 방언은 전과 같다.

## 4. 확인

- 2절의 연쇄 경로 규칙은 문서만으로 분명하지 않아, 무작위로 만든 스키마 847개(외래 키 3,782개)를 서버에 넣어 본 답과 맞췄다. 어긋난 것이 없었다.
- `testing/ddl/sqlserver.dbtest.ts`: 예제와 표 모델의 카탈로그, 주석과 기본값의 글자, 역슬래시와 줄바꿈, 무작위 스키마 40개(내보낸 글이 모두 실행되고, 뺀 동작을 되돌리면 서버가 거부한다).
- 기준 글: `core/src/ddl/golden/shop.sqlserver.sql`.

## 5. 알려진 한계

- 키의 크기(클러스터 900바이트, 그 밖 1,700바이트)와 컬럼 수(32개)는 보지 않는다.
- 주석이나 기본값의 글에 `GO`만 있는 줄이나 `$(이름)`이 있으면 `sqlcmd`가 글을 나누거나 바꾼다.
- 받은 파일에는 BOM이 없다. 한국어 Windows의 `sqlcmd`는 `-f 65001`을 주어야 한글을 바르게 읽는 것으로 안다(Windows에서 확인하지 않았다).
- 대소문자를 구분하는 정렬의 DB에서는 쓸 수 있는 이름도 겹친다고 한다.
