# DB 주석 칸

테이블, 컬럼, 키(인덱스)에 DDL의 주석을 따로 적는 칸을 둔다(사용자 결정, 2026-12-27). 전에는 논리명이 주석을 겸했고, 인덱스의 주석은 저장할 곳이 없어 가져올 때 말없이 사라졌다.

## 1. 형식

`physical.comment`(빈 글이 아닌 글, 없어도 된다)를 엔터티, 속성, 키에 둔다. `formatVersion`은 `"0.1"` 그대로다. 이 칸을 쓴 파일은 이 칸을 모르는 앞 판의 도구가 오류로 본다. 쓰지 않은 모델은 바뀌는 것이 없다.

## 2. 규칙

- **FR-01 내보내기**: 적은 주석을 그대로 쓴다. 테이블과 컬럼은 비어 있으면 전처럼 논리명을 쓴다(물리명과 같으면 쓰지 않는다). 키는 적은 것만 쓴다.

  | DBMS | 키의 주석 | 한도 |
  | --- | --- | --- |
  | PostgreSQL | `COMMENT ON INDEX`(PK와 UNIQUE도 인덱스다) | 없다 |
  | MySQL | 키 정의 뒤의 `COMMENT '…'` | 1,024자 |
  | SQL Server | `sp_addextendedproperty`의 `N'INDEX'` | 3,750자(UTF-16 단위) |

  한도를 넘으면 `comment-too-long` 오류이고 자리는 `/…/physical/comment`다. PostgreSQL은 컬럼이 같은 PK와 UNIQUE를 인덱스 하나로 합치므로 뒤의 것의 주석은 쓰지 않는다.
- **FR-02 가져오기**: 테이블과 컬럼의 주석은 전처럼 논리명이 된다. 줄바꿈이 있거나 60자를 넘으면 이름이 아니라 설명으로 보고 `physical.comment`에 두며, 논리명은 물리명이 된다(`nameSource: inferred`). 키의 주석은 언제나 `physical.comment`다. PostgreSQL의 `COMMENT ON INDEX`는 스키마와 `search_path`로 인덱스를 찾고, 이름이 없는 PK는 `<테이블>_pkey`로 본다. 찾지 못하면 `option-ignored` 경고다.
- **FR-03 `ALTER` 초안**: 키의 주석만 바뀌면 PostgreSQL은 `COMMENT ON INDEX`를 쓴다. MySQL은 인덱스를 다시 만들어야 해서 문장을 `--`로 두고 `key-comment` 주의를 낸다. 새로 만드는 키에는 두 DBMS 모두 주석이 붙는다.
- **FR-04 DBML**: 인덱스의 `note`로 오간다. PostgreSQL에서 이름이 없는 인덱스의 `note`는 받지 않고 알린다(PK는 받는다).
- **FR-05 엑셀**: 기본 서식의 인덱스 정의서에 "주석" 열이 있다. 서식에 `{{table.comment}}`, `{{column.comment}}`, `{{index.comment}}`를 쓸 수 있고 적은 것만 나온다.
- **FR-06 명령과 MCP**: 만들기와 고치기의 `physical.comment`, 고치기의 `unset: ["physical.comment"]`.
- **FR-07 화면**: 엔터티와 속성 폼의 "DB 주석 (비우면 논리명)", 키 폼의 "DB 주석". 화면에서는 PK를 키 폼으로 고치지 않으므로 PK의 주석은 파일이나 MCP로 적는다.

## 3. 결정

1. **논리명이 여전히 기본이다.** 주석을 논리명으로 쓰던 모델의 DDL이 한 글자도 바뀌지 않는다.
2. **정의(`definition`)를 주석으로 내지 않는다.** 정의는 길고 업무의 말이라, DB에 남길 글은 사람이 정한다.
3. **60자**는 이름과 설명을 가르는 어림이다. 틀리면 논리명을 고치면 되고 글은 없어지지 않는다.
4. **MySQL에서 외래 키와 이름이 같은 인덱스**는 전처럼 버리지만, 주석이 있으면 남긴다.

## 4. 알려진 한계

- 짧은 한 줄 주석을 적어 내보낸 DDL을 다시 가져오면 그 글이 논리명이 된다. DDL에는 둘을 가를 표시가 없다. 다시 내보낸 DDL은 같다.
- PostgreSQL의 `COMMENT ON CONSTRAINT`는 읽지 않는다.
- DB와 합치기는 주석의 차이를 보이지 않는다. 새로 받는 테이블·컬럼·키에는 주석이 함께 온다.
