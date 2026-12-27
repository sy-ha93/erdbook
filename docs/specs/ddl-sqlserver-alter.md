# SQL Server의 `ALTER` 초안

SQL Server를 더하는 일의 셋째 단계다([전체와 내보내기](./ddl-sqlserver.md), [가져오기](./ddl-sqlserver-import.md)). 공통 규칙은 [`ddl-alter.md`](./ddl-alter.md)이고 여기에는 다른 것만 적는다. 코드는 `packages/core/src/ddl-alter/sqlserver.ts`다.

## 1. 되는 것

`ddlAlter(전, 후, 'sqlserver')`, 화면의 "ALTER 초안", `erdbook export alter … --dialect sqlserver`, `erdbook report`.

## 2. 규칙

- **한 트랜잭션**: `SET XACT_ABORT ON`과 `TRY … CATCH`로 감싼다. 어디서 실패해도 모두 되돌린다. `sp_rename` 같은 프로시저의 오류는 `XACT_ABORT`만으로 멈추지 않아 `CATCH`가 필요하다. `GO`가 없는 한 배치다.
- **이름**: 테이블·컬럼·키·인덱스는 `sp_rename`, 스키마는 `ALTER SCHEMA … TRANSFER`다. 테이블, 키 제약, 외래 키의 이름은 스키마 안에서 한 무리이고 인덱스의 이름은 테이블마다다. 이름이 바뀐 외래 키는 뗐다가 다시 단다.
- **타입과 NULL**: `ALTER COLUMN`은 그 컬럼의 키, 인덱스, 외래 키, 기본값이 있으면 거부된다. 그래서 떼고, 바꾸고, 다시 단다. 다시 단 것은 새것이 아니라 주의를 내지 않는다.
- **기본값**: 제약의 이름을 서버가 지었으므로 카탈로그에서 찾아 뗀다(`SET @sql = …; EXEC (@sql)`). 새 컬럼의 기본값은 `WITH VALUES`로 있는 행에도 채운다(다른 DBMS와 같게).
- **계산 컬럼**: 식이 바뀌면 지우고 다시 더한다(값은 계산되므로 잃는 것이 없다). 같은 초안에서 더한 컬럼을 읽을 수 있게 `EXEC`로 감싼다.
- **주석**: `sp_addextendedproperty`, `sp_updateextendedproperty`, `sp_dropextendedproperty`.
- **같은 타입**: 서버가 채우는 값은 같은 것으로 본다(`datetime2`와 `datetime2(7)`).
- 없어질 테이블의 연쇄 삭제가 새 외래 키와 함께 두 번째 경로를 만들면 그 외래 키를 먼저 뗀다.

### 하지 않고 알리는 것 (`not-altered`)

SQL Server가 있는 컬럼을 그렇게 고치지 못한다. 컬럼(또는 그 부분)을 그대로 두고 알린다. 나머지 문장은 그대로 실행된다. 그러려고 두 가지를 함께 한다.

- 외래 키로 이어진 컬럼은 타입이 같아야 하므로, 한쪽이 남으면 다른 쪽도 그대로 두고 알린다.
- 남은 컬럼에 만들 수 없는 새 키·인덱스·외래 키는 만들지 않고 `key-not-made`로 알린다.

| 바꾸려는 것 | |
| --- | --- |
| `IDENTITY`를 붙이거나 떼거나 시작값을 바꾸기 | 타입의 나머지(`int`를 `bigint`로)는 바꾼다 |
| 계산 컬럼과 보통 컬럼 사이 | |
| `rowversion`에서, 또는 `rowversion`으로 | |
| 바로 변환되지 않는 타입 사이(`int`를 `date`로, 글을 `varbinary`로) | 서버에 물어 만든 표를 쓴다 |
| `MASKED`, `ENCRYPTED`가 있는 컬럼 | |
| 없어질 `IDENTITY` 컬럼이 남은 테이블에 `IDENTITY` 컬럼 더하기 | `IDENTITY` 없이 더한다 |

### 값의 주의

`nvarchar`를 `varchar`로 바꾸면 코드 페이지에 없는 글자가 오류 없이 `?`가 되고, 소수 자릿수를 줄이면 오류 없이 반올림된다(둘 다 `values-cut`). 코드 페이지가 다른 `COLLATE`로 바꾸는 것도 같다. 길이가 모자라면 실패한다(`length-reduced`). `binary(n)`은 길어지면 오른쪽에 0이 붙는다(`zeros-added`).

글, 숫자, 일시처럼 종류가 다른 타입 사이는 `converted`다. 실패하는 값도 있고 오류 없이 달라지는 값도 있다(`int` 12345를 `varchar(2)`로 바꾸면 `*`, `datetime`을 글로 바꾸면 초가 사라진다).

## 3. 결정

1. **`IDENTITY`를 바꾸려고 테이블을 다시 만들지 않는다.** 새 테이블에 옮기고 이름을 바꾸는 길이 있지만, 초안이 모르는 트리거·CHECK·권한이 사라진다. 사람이 정하게 알린다.
2. **키는 늘 뗐다 단다.** `varchar`를 늘리는 것처럼 떼지 않아도 되는 경우가 있지만, 가리지 않고 같은 길로 한다. 큰 테이블에서는 인덱스를 다시 만드는 시간이 든다.

## 4. 확인

`testing/ddl-alter/sqlserver.dbtest.ts`: 앞 버전의 DB에 초안을 실행한 카탈로그가 뒤 버전의 DB와 같다(이름 붙인 경우 16개와 무작위 변경 8개, 앞뒤 양쪽. 만들 때 무작위 25개를 돌렸다). 실패하면 아무것도 바뀌지 않는 것, 행이 남는 것도 본다. SQL Server 2022에서만 해 보았다.

## 5. 알려진 한계

- 계산 컬럼이 읽는 컬럼의 타입, NULL 여부, 이름을 바꾸면 서버가 거부한다(되돌아간다). 뷰, CHECK도 같다.
- `sqlcmd`로 실행할 때 계산 컬럼에 인덱스나 `PERSISTED`가 있으면 `-I`(`QUOTED_IDENTIFIER ON`)가 있어야 한다.
- 클러스터형·필터 인덱스 같은 옵션은 모델에 없어 다시 달 때 기본으로 돌아간다.
