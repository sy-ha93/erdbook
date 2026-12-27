# SQLite의 DDL 가져오기

SQLite를 더하는 일의 둘째 단계다([전체와 내보내기](./ddl-sqlite.md)). 공통 규칙은 [`ddl-import.md`](./ddl-import.md)이고 여기에는 다른 것만 적는다. 코드는 `packages/core/src/ddl-import/`이고 SQLite만의 것은 `sqlite.ts`에 있다.

## 1. 되는 것

- `importDdl(글, 'sqlite')`, `erdbook import ddl <file> --dialect sqlite`, 화면의 "DDL·DBML에서 만들기"와 "DB와 합치기".
- `sqlite3 <파일> .schema`와 `.dump`의 결과, 손으로 쓴 스크립트를 읽는다. DB 파일(`.db`)은 읽지 않는다.
- `ALTER` 초안과 DBML은 아직이다.

## 2. 규칙

- **문장**: `;`에서 끝난다. 트리거는 `BEGIN` 안의 `;`이 아니라 `; END;`에서 끝난다. 줄의 처음이 `.`인 `sqlite3`의 명령, `PRAGMA`, `ATTACH`, `INSERT`, `sqlite_`로 시작하는 테이블은 조용히 넘긴다. 뷰, 트리거, 가상 테이블, 임시 테이블은 읽지 않고 알린다.
- **이름**: `"a"`, `` `a` ``, `[a]`, 그리고 이름 자리의 `'a'`를 이름으로 읽는다. 적은 대로 두고 영문 대소문자를 가리지 않고 찾는다. `main.`은 뗀다.
- **타입**: 적은 이름을 논리 타입으로 읽고, 내보낼 이름과 다르면 `physical.types.sqlite`에 남긴다(`INT`, `NVARCHAR(50)`). 타입이 없는 컬럼은 같은 방식으로 값을 담는 `blob`으로 두고 알린다. `COLLATE`와 계산 컬럼(`AS (…)`)은 타입의 글에 남는다.
- **자동 증가**: `INTEGER PRIMARY KEY AUTOINCREMENT`와 `PRIMARY KEY (id AUTOINCREMENT)`를 모두 읽어 타입의 글에 `AUTOINCREMENT`로 남긴다.
- **기본값**: `x'…'`는 글의 바이트면 그 글로 읽는다. `DEFAULT "a"`와 `DEFAULT a`는 SQLite가 읽는 대로 글 `a`다. 식을 싼 괄호 하나는 뗀다.
- **제약**: 테이블 제약 사이에 쉼표가 없어도 읽는다. `ON CONFLICT`, `DEFERRABLE`, 인덱스의 `COLLATE`와 `DESC`, `STRICT`, `WITHOUT ROWID`는 알리고 뺀다. `WHERE`나 식이 있는 인덱스는 가져오지 않는다.
- **주석**: SQLite에는 주석을 다는 문장이 없고 `CREATE TABLE`의 글을 그대로 간직하므로 그 글에서 읽는다.
  - 컬럼과 키의 정의가 끝난 줄에 이어진 `-- 글`과 `/* 글 */`(쉼표의 앞이나 뒤)이 그것의 주석이다. `/* */`은 여러 줄이어도 된다.
  - `CREATE TABLE t (`에 이어진 것은 테이블의, `CREATE INDEX`의 괄호 안 처음이나 끝의 것은 인덱스의 주석이다.
  - 홀로 선 줄의 주석(구역 제목 등)과 Rails가 붙이는 꼬리표(`/*application='Blog'*/`)는 읽지 않는다.
  - 이름이 될지 설명이 될지는 다른 DBMS와 같다([DB 주석](./physical-comment.md)).

## 3. 결정

1. **줄 끝의 주석을 논리명으로 읽는다.** 다른 자리가 없고, 사람이 손으로 쓴 스키마에서도 컬럼의 뜻을 적는 흔한 자리다. 뜻이 아닌 글(`-- TODO`)이 이름이 될 수 있지만 화면에서 바로 보인다.
2. **내보낼 때는 `/* */`으로 쓴다.** `--`는 여러 줄 주석을 다음 컬럼 위의 주석과 구분할 수 없고, DB가 컬럼을 더할 때 옆 컬럼으로 옮겨간다.

## 4. 확인

- `ddl-import/sqlite.test.ts`: 기준 글의 왕복은 바이트까지 같다. 무작위로 바꾼 모델을 내보내고, 가져와 다시 내보낸 것을 실제 SQLite에 넣어 컬럼, 키, 외래 키가 같은지 본다. 사람이 쓴 꼴의 스크립트, 여러 줄 주석, DB와 합치기를 본다.

## 5. 알려진 한계

- `integer`가 아닌 기본 키에 `NOT NULL`이 없으면 SQLite는 NULL을 받지만, 모델에서는 NOT NULL이 된다.
- `ALTER TABLE`은 컬럼 더하기만 읽는다. 테이블을 새로 만들어 이름을 바꾸는 이주 스크립트는 읽지 못하므로 `.schema`의 결과를 준다.
- 전문 검색(FTS)의 내부 테이블(`…_data`, `…_idx`)은 `.dump`에 보통 테이블로 나와 그대로 들어온다.
- `json`과 `uuid`는 내보낼 때 `text`와 `char(36)`이 되어, 다시 가져오면 문자열이다.
- SQLite는 한 테이블의 제약 둘이 같은 이름이어도 받는다. 가져오기는 되지만 내보낼 때 `duplicate-name` 오류가 나므로 이름을 고친다.
