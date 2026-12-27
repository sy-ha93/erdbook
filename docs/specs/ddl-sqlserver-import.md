# SQL Server의 DDL 가져오기

SQL Server를 더하는 일의 둘째 단계다([전체와 내보내기](./ddl-sqlserver.md)). 공통 규칙은 [`ddl-import.md`](./ddl-import.md)이고 여기에는 다른 것만 적는다.

## 1. 되는 것

- `importDdl(글, 'sqlserver')`, `erdbook import ddl <file> --dialect sqlserver`, 화면의 "DDL·DBML에서 만들기"와 "DB와 합치기"(`planDdlMerge`, `ddlMergeCommand`).
- SSMS의 "스크립트 생성", `mssql-scripter`, 손으로 쓴 T-SQL을 읽는다. DB에 접속하지 않는다.
- `ALTER` 초안은 [`ddl-sqlserver-alter.md`](./ddl-sqlserver-alter.md)에 있다. DBML은 아직이다.

## 2. 규칙

### 파일

- UTF-16(BOM이 있는 것)도 읽는다. SSMS가 그렇게 저장하기도 한다. 화면은 CP949도 읽고, CLI는 UTF-8과 UTF-16만 읽는다.
- 화면은 `GO` 줄, `[이름]`, `nvarchar(`, `identity(` 같은 SQL Server만의 것이 있으면 DBMS를 SQL Server로 고른다. 백틱이나 `ENGINE=`이 있으면 MySQL이 먼저다.

### 문장 나누기 (`ddl-import/batch.ts`)

- `GO`만 있는 줄(뒤에 횟수, `;`, `--` 주석이 있어도 된다)에서 끝난다. 괄호가 닫히지 않았어도 끝나므로 잘린 문장 하나가 나머지를 삼키지 않는다.
- `;`은 없어도 된다. 괄호 밖에서 문장만 시작할 수 있는 예약어(`CREATE`, `ALTER`, `EXEC`, `IF`, `SET` 등)가 오면 새 문장이다. `ON DELETE SET NULL`, `ALTER TABLE … DROP`, `GRANT … TO`, `CREATE OR ALTER`처럼 문장 안에서도 쓰이는 자리는 뺀다.
- 프로시저, 함수, 트리거, 뷰는 `GO`까지가 한 문장이다. 안의 `CREATE TABLE`은 읽지 않는다.
- `IF NOT EXISTS (…) BEGIN CREATE TABLE … END`의 `CREATE TABLE`은 읽는다. 조건은 보지 않는다.

### 이름

- `[이름]`(`]]`는 `]`), `"이름"`, 맨 이름. 비교는 내보내기와 같이 흔한 정렬(`…_CI_AS`)을 따른다.
- **`dbo`는 스키마가 없는 것으로 읽는다.** 이름에 스키마가 없으면 서버가 `dbo`에서 찾고, 내보내기는 스키마가 없는 테이블에 `[dbo]`를 적는다. 그래서 DDL은 그대로이고 모델의 이름에 `dbo`가 붙지 않는다.
- `USE`는 데이터베이스라 무시한다. 세 부분 이름의 데이터베이스도 뗀다.

### 컬럼

- `[nvarchar](50)`은 `nvarchar(50)`이다. 사용자 타입(`[dbo].[Phone]`)은 적힌 그대로 둔다. 타입을 만드는 문장(`CREATE TYPE`)은 가져오지 않고, 내보낼 때 먼저 있어야 한다고 알린다.
- 논리 타입의 표는 `type-table.ts`의 `SQLSERVER`다. `numeric`은 `decimal`과 따로 적힌 글을 남긴다(둘 사이의 외래 키를 서버가 거부한다). `datetime2(0)`의 0은 논리 타입에 담지 못해 적힌 글로 남긴다.
- `IDENTITY`, `ROWGUIDCOL`, `SPARSE`, `COLLATE`, `MASKED WITH (…)`는 타입의 글에 남는다. 계산 컬럼은 `AS (…) PERSISTED`가 타입의 글이고, 내보낼 때 `NULL`과 기본값을 적지 않는다.
- `NULL`도 `NOT NULL`도 없으면 NULL을 받는 것으로 읽는다. `rowversion`(`timestamp`)과 `sysname`은 반대다(서버가 그렇다).
- 기본값은 바깥 괄호를 모두 벗겨 읽는다(`((0))`은 `0`). `ALTER TABLE … ADD CONSTRAINT … DEFAULT … FOR …`도 읽는다. 기본값 제약의 이름은 남기지 않는다.
- `NEXT VALUE FOR`가 든 기본값은 시퀀스가 먼저 있어야 한다고 알린다(`sequence-not-imported`).
- `ALTER COLUMN`은 타입과 NULL 여부를 바꾸고 기본값과 `IDENTITY`를 남긴다.
- 역슬래시와 바로 뒤 줄바꿈은 글에서 지운다(서버가 그렇다).

### 키, 관계, 주석

- `CLUSTERED`·`NONCLUSTERED`는 기본과 다를 때만(PK가 `NONCLUSTERED`, 그 밖이 `CLUSTERED`) `option-ignored`로 알린다. `INCLUDE`와 `DESC`도 알린다. `WHERE`가 있는 인덱스는 가져오지 않는다(`index-skipped`).
- **유일 인덱스의 이름**은 테이블마다 따로지만 내보낼 때는 제약(`CONSTRAINT … UNIQUE`)이라 스키마 안에서 겹치지 않아야 한다. 겹치면 뒤의 것의 이름을 버리고 알린다.
- `COLUMNSTORE`, `XML`, `SPATIAL`, `FULLTEXT` 인덱스는 가져오지 않고 알린다.
- `WITH CHECK`, `NOCHECK`, `CHECK CONSTRAINT`, `NOT FOR REPLICATION`, 파일 그룹, `WITH (…)`의 저장 옵션은 구조가 아니라 알리지 않고 버린다.
- 컬럼 옆의 `REFERENCES`는 외래 키다(MySQL과 다르다).
- `sp_addextendedproperty`·`sp_updateextendedproperty`의 `MS_Description`이 주석이다. 테이블, 컬럼, 인덱스, 키 제약의 것을 읽고, 매개변수에 이름이 있어도 없어도 된다. 값이 변수(`@v`)면 읽지 못했다고 알린다. 키가 아닌 제약(CHECK 등)의 설명은 담을 곳이 없다고 알린다. 다른 속성과 다른 대상은 무시한다.
- 시간 테이블(`SYSTEM_VERSIONING`)은 보통 테이블로 가져오고 알린다.
- `sp_rename`과 `ALTER SCHEMA … TRANSFER`는 따르지 않고 알린다.

### 합치기

- 서버가 채우는 값은 같은 타입으로 본다: `datetime2`와 `datetime2(7)`, `decimal`과 `decimal(18,0)`, `IDENTITY`와 `IDENTITY(1,1)`.
- 외래 키의 이름이 스키마 안에서 겹치지 않아야 하는 것은 MySQL과 같은 길로 다룬다.

## 3. 결정

1. **`;`이 없는 글을 예약어로 나눈다.** `;`이나 `GO`를 요구하면 흔한 스크립트가 통째로 읽히지 않는다. 쓰는 낱말은 T-SQL의 예약어라 따옴표 없는 이름일 수 없다.
2. **`dbo`를 뗀다.** 남기면 거의 모든 모델의 이름과 트리에 `dbo`가 붙고, 다른 DBMS로 내보낼 때 스키마가 된다. 잃는 것은 "`dbo`라고 적었는가"뿐이다.
3. **조건(`IF`)을 풀지 않는다.** 만드는 문장이 있으면 만든 것으로 본다.

## 4. 확인

- `testing/ddl-import/sqlserver.dbtest.ts`: SSMS가 만드는 꼴의 스크립트, 손으로 쓴 스크립트, 예제의 기준 DDL을 실제 SQL Server 2022에 넣은 카탈로그와, 가져와 다시 내보낸 것을 넣은 카탈로그가 같다(컬럼의 타입·NULL·자동 증가·계산식·기본값·정렬, 키, 외래 키의 동작, 주석).
- 기준 DDL(`shop.sqlserver.sql`)을 가져와 내보내면 바이트까지 같다.
- 표본 `ddl-import/fixtures/shop.ssms.sql`은 SSMS의 출력을 본떠 손으로 쓴 것이다. 실제 SSMS가 저장한 파일로는 해 보지 못했다.

## 5. 알려진 한계

- `QUOTED_IDENTIFIER`가 켜진 것으로 읽는다. 꺼진 글의 `"…"`는 글이 아니라 이름으로 읽힌다.
- `DECLARE`한 변수를 거친 주석(SSMS 디자이너의 "변경 스크립트")은 읽지 못했다고 알린다.
- `CREATE TYPE … FROM`의 별칭 타입은 풀지 않아 그 컬럼에 논리 타입이 없다.
- `SELECT … INTO`로 만드는 테이블은 보지 않는다.
