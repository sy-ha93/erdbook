# Oracle의 DDL 가져오기

Oracle을 더하는 일의 둘째 단계다([전체와 내보내기](./ddl-oracle.md)). 공통 규칙은 [`ddl-import.md`](./ddl-import.md)이고 여기에는 다른 것만 적는다.

## 1. 되는 것

- `importDdl(글, 'oracle')`, `erdbook import ddl <file> --dialect oracle`, 화면의 "DDL·DBML에서 만들기"와 "DB와 합치기"(`planDdlMerge`, `ddlMergeCommand`).
- `DBMS_METADATA.GET_DDL`의 결과, SQL Developer의 내보내기, 손으로 쓴 SQL*Plus 스크립트를 읽는다. DB에 접속하지 않는다.
- `ALTER` 초안과 DBML은 아직이다.

## 2. 규칙

### 문장 나누기 (`ddl-import/sqlplus.ts`)

- `;`과, 그것만 있는 줄의 `/`에서 끝난다.
- **`;`이 없어도 된다.** `DBMS_METADATA`는 기본으로 `;`을 쓰지 않는다. 줄의 처음에 `CREATE TABLE`, `ALTER TABLE`, `COMMENT ON`, `GRANT`처럼 문장만 시작하는 말이 오고 괄호가 닫혀 있으면 새 문장이다.
- 트리거, 프로시저, 함수, 패키지, 타입 본문, 이름 없는 블록(`BEGIN`, `DECLARE`)은 안의 `;`에서 끝나지 않는다. `/` 줄이나, `;` 다음 줄의 처음에 오는 새 문장에서 끝난다. 안의 `CREATE TABLE`은 읽지 않는다.
- `SET`, `PROMPT`, `REM`, `SPOOL`, `EXEC`, `@파일` 같은 SQL*Plus의 명령은 한 줄이고 무시한다. `@파일`의 내용은 읽지 않는다.

### 이름과 글

- 따옴표 없는 이름은 대문자가 된다(서버가 그렇다). 따옴표가 있으면 적힌 그대로이고, 대소문자가 다르면 다른 이름이다.
- 스키마(`"HR"."EMP"`)는 남는다. `ALTER SESSION SET CURRENT_SCHEMA = hr`는 그 뒤 이름의 스키마다.
- `q'[it's]'`와 `N'…'`도 글이다.

### 컬럼

- 논리 타입의 표는 `type-table.ts`의 `ORACLE`과 `oracleTypeOf`다. 논리 타입만으로 같은 타입이 나오지 않으면 적힌 글이 `physical.types.oracle`에 남는다.
  - `NUMBER(10,0)`은 정수, 그 밖의 `NUMBER(p)`는 소수점 없는 십진수다. `NUMBER(*,0)`, `INTEGER`, 자릿수 없는 `NUMERIC`·`DECIMAL`은 정수이고 적힌 글이 남는다.
  - `VARCHAR2(20)`은 바이트 길이라 적힌 글이 남는다. `VARCHAR2(20 CHAR)`는 남지 않는다.
  - `NUMBER(1)`은 불리언이 아니라 십진수다. 한 자리 코드와 구분할 수 없다.
- 자동 증가(`GENERATED … AS IDENTITY`)는 서버의 기본과 다른 선택만 남긴다. 가상 컬럼은 식까지 타입의 글이다.
- `DATE '…'`, `TIMESTAMP '…'`, `TO_DATE('…', 'YYYY-MM-DD HH24:MI:SS')`, 시각의 `INTERVAL`, `TO_CLOB(…) || …`은 내보내기가 쓰는 꼴이라 글로 읽는다. 날짜 컬럼의 맨 글(`'01-JAN-24'`)은 세션의 형식에 따라 뜻이 달라 식으로 남긴다.
- `DEFAULT ON NULL`은 NOT NULL로 읽고 알린다.
- 시퀀스를 쓰는 기본값은 시퀀스가 먼저 있어야 한다고 알린다(`sequence-not-imported`).
- `ALTER TABLE`의 `ADD`, `MODIFY`는 괄호가 있어도 없어도 읽는다. `MODIFY`는 적은 것만 바꾼다(`INVISIBLE`, `DROP IDENTITY`, 가상 컬럼의 식도). `DROP`, `RENAME`, `SET UNUSED`, `DISABLE CONSTRAINT`, `MODIFY … ENCRYPT`는 따르지 않고 알린다.

### 키와 관계

- `ENABLE`, `VALIDATE`, `RELY`, `USING INDEX …`와 저장 절은 알리지 않고 버린다. `DISABLE`, `DEFERRABLE`, `INITIALLY DEFERRED`는 알린다.
- **기본 키나 유일 키와 같은 컬럼의 인덱스**는 그 키가 쓰는 인덱스라 알리지 않고 버린다. Oracle은 같은 컬럼의 인덱스를 둘 두지 못한다. LOB의 시스템 인덱스(`SYS_IL…$$`)도 버린다.
- 식 인덱스와 `INDEXTYPE`이 있는 인덱스(Oracle Text 등)는 가져오지 않고 알린다. `BITMAP`과 `DESC`는 떼고 알린다. `DESC`인 인덱스는 키와 같은 컬럼이어도 따로 있는 것이다.
- 키의 이름과 같은 인덱스 이름은 버리고 알린다. 내보내면 키가 그 이름의 인덱스를 만들어 겹친다.
- `NOT NULL DISABLE`은 NULL을 받는 것으로 읽고 알린다. `PERIOD FOR`와 `SCOPE FOR`는 알리고 뺀다.
- 임시 테이블, `CREATE TABLE … AS`, 뷰, 머티리얼라이즈드 뷰는 가져오지 않고 알린다.

### 합치기

- 서버가 쓰는 꼴과 같은 타입으로 본다: `timestamp`와 `TIMESTAMP (6)`, `integer`와 `NUMBER(*,0)`, `varchar`와 `VARCHAR2`.
- 자동 증가의 `START WITH`는 견주지 않는다. `DBMS_METADATA`는 처음 정한 값이 아니라 지금까지 센 값을 쓴다.
- 기본값은 DDL에 쓰는 글로 견준다. 불리언의 `true`와 DB의 `1`, 시각의 `09:00`과 `09:00:00`이 같다.

### 화면

- `VARCHAR2(`, `NUMBER(…)`, `SEGMENT CREATION`이 있으면 DBMS를 Oracle로 고른다. 백틱이나 `ENGINE=`이 있으면 MySQL이 먼저다.

## 3. 결정

1. **줄의 처음에서만 문장을 나눈다.** `COMMENT`는 예약어가 아니라 컬럼 이름일 수 있다. `DBMS_METADATA`와 사람이 쓴 글은 모두 문장을 새 줄에서 시작한다.
2. **스키마를 떼지 않는다.** SQL Server의 `dbo` 같은 기본 스키마가 없다. 스키마가 없는 모델과 합칠 때는 이름만으로 짝지어진다.
3. **트리거로 만든 자동 증가를 추측하지 않는다.** 트리거 안을 읽어야 하고 틀리면 조용히 잘못된 모델이 된다.

## 4. 확인

- `testing/ddl-import/oracle.dbtest.ts`: 손으로 쓴 스크립트와 예제의 기준 DDL을 실제 Oracle 23에 넣고, `DBMS_METADATA`가 준 글을 가져와 다시 내보낸 것을 넣은 카탈로그가 처음과 같다. `;`이 있는 꼴과 없는 꼴, 키를 `ALTER`로 뺀 꼴을 모두 본다.
- 기준 DDL(`shop.oracle.sql`)을 가져와 내보내면 바이트까지 같다.
- 표본 `ddl-import/fixtures/shop.oracle-metadata.sql`은 실제 서버의 출력이다.

## 5. 알려진 한계

- SQL Developer와 Data Pump(`impdp … SQLFILE`)가 만든 파일로는 해 보지 못했다. 19c의 출력도 보지 못했다.
- 객체 테이블(`CREATE TABLE … OF`)은 가져오지 않고 알린다.
- 따옴표 없이 `primary`나 `foreign`이라는 컬럼이 있으면 그 테이블을 읽지 못했다고 알린다.
- 물리명이 소문자인 모델은 따옴표 없이 만든 DB와 짝지어지지 않는다.
