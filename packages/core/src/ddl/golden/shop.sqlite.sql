-- erdbook DDL export
-- model: shop
-- dialect: sqlite

CREATE TABLE "ADDRESS" ( /* 주소 */
  "ADDR_NO" integer NOT NULL /* 주소번호 */,
  "CUST_NO" integer NOT NULL /* 고객번호 */,
  "ZIP_CD" varchar(10) /* 우편번호 */,
  "ADDR" varchar(200) NOT NULL /* 주소 */,
  CONSTRAINT "ADDRESS_pk" PRIMARY KEY ("ADDR_NO"),
  CONSTRAINT "ADDRESS_customer_has_address" FOREIGN KEY ("CUST_NO") REFERENCES "CUSTOMER" ("CUST_NO") ON DELETE CASCADE
);

CREATE TABLE "CATEGORY" ( /* 카테고리 */
  "CTGR_NO" integer NOT NULL /* 카테고리번호 */,
  "CTGR_NM" varchar(100) NOT NULL /* 카테고리명 */,
  "PARENT_CTGR_NO" integer /* 상위카테고리번호 */,
  CONSTRAINT "CATEGORY_pk" PRIMARY KEY ("CTGR_NO"),
  CONSTRAINT "CATEGORY_category_has_subcategory" FOREIGN KEY ("PARENT_CTGR_NO") REFERENCES "CATEGORY" ("CTGR_NO")
);

CREATE TABLE "CORPORATE_CUSTOMER" ( /* 법인고객 */
  "CUST_NO" integer NOT NULL /* 고객번호 */,
  "BIZ_REG_NO" varchar(10) NOT NULL /* 사업자등록번호 */,
  CONSTRAINT "CORPORATE_CUSTOMER_pk" PRIMARY KEY ("CUST_NO"),
  CONSTRAINT "CORPORATE_CUSTOMER_ak_biz_reg_no" UNIQUE ("BIZ_REG_NO"),
  CONSTRAINT "CORPORATE_CUSTOMER_customer_is_corporate" FOREIGN KEY ("CUST_NO") REFERENCES "CUSTOMER" ("CUST_NO")
);

CREATE TABLE "CUSTOMER" ( /* 고객 */
  "CUST_NO" integer NOT NULL /* 고객번호 */,
  "CUST_NM" varchar(100) NOT NULL /* 고객명 */,
  "CUST_TYPE_CD" varchar(1) NOT NULL /* 고객유형코드 */,
  "EMAIL" varchar(320) /* 이메일 */,
  CONSTRAINT "PK_CUSTOMER" PRIMARY KEY ("CUST_NO"),
  CONSTRAINT "UK_CUSTOMER_EMAIL" UNIQUE ("EMAIL")
);

CREATE TABLE "ORDERS" ( /* 주문 */
  "ORD_NO" integer NOT NULL /* 주문번호 */,
  "CUST_NO" integer NOT NULL /* 고객번호 */,
  "SHIP_ADDR_NO" integer NOT NULL /* 배송주소번호 */,
  "BILL_ADDR_NO" integer /* 청구주소번호 */,
  "ORD_DTM" datetime NOT NULL /* 주문일시 */,
  "CREATED_AT" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP) /* 생성일시 */,
  CONSTRAINT "ORDERS_pk" PRIMARY KEY ("ORD_NO"),
  CONSTRAINT "FK_ORDERS_CUSTOMER" FOREIGN KEY ("CUST_NO") REFERENCES "CUSTOMER" ("CUST_NO") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ORDERS_order_bills_to" FOREIGN KEY ("BILL_ADDR_NO") REFERENCES "ADDRESS" ("ADDR_NO") ON DELETE SET NULL,
  CONSTRAINT "ORDERS_order_ships_to" FOREIGN KEY ("SHIP_ADDR_NO") REFERENCES "ADDRESS" ("ADDR_NO")
);
CREATE INDEX "IX_ORDERS_CUST_DTM" ON "ORDERS" ("CUST_NO", "ORD_DTM");

CREATE TABLE "ORDER_ITEM" ( /* 주문항목 */
  "ORD_NO" integer NOT NULL /* 주문번호 */,
  "LINE_NO" integer NOT NULL /* 항목순번 */,
  "PROD_NO" integer NOT NULL /* 상품번호 */,
  "QTY" integer NOT NULL DEFAULT 1 /* 수량 */,
  "UNIT_PRICE" decimal(15,2) NOT NULL /* 단가 */,
  CONSTRAINT "ORDER_ITEM_pk" PRIMARY KEY ("ORD_NO", "LINE_NO"),
  CONSTRAINT "ORDER_ITEM_order_contains_item" FOREIGN KEY ("ORD_NO") REFERENCES "ORDERS" ("ORD_NO") ON DELETE CASCADE,
  CONSTRAINT "ORDER_ITEM_product_ordered_as_item" FOREIGN KEY ("PROD_NO") REFERENCES "PRODUCT" ("PROD_NO")
);

CREATE TABLE "PERSONAL_CUSTOMER" ( /* 개인고객 */
  "CUST_NO" integer NOT NULL /* 고객번호 */,
  "BIRTH_DT" date /* 생년월일 */,
  CONSTRAINT "PERSONAL_CUSTOMER_pk" PRIMARY KEY ("CUST_NO"),
  CONSTRAINT "PERSONAL_CUSTOMER_customer_is_personal" FOREIGN KEY ("CUST_NO") REFERENCES "CUSTOMER" ("CUST_NO")
);

CREATE TABLE "PRODUCT" ( /* 상품 */
  "PROD_NO" integer NOT NULL /* 상품번호 */,
  "PROD_NM" varchar(100) NOT NULL /* 상품명 */,
  "CTGR_NO" integer NOT NULL /* 카테고리번호 */,
  "PRICE" decimal(15,2) NOT NULL /* 판매가 */,
  "SPEC" text /* 상품사양 */,
  CONSTRAINT "PRODUCT_pk" PRIMARY KEY ("PROD_NO"),
  CONSTRAINT "PRODUCT_category_classifies_product" FOREIGN KEY ("CTGR_NO") REFERENCES "CATEGORY" ("CTGR_NO")
);

CREATE TABLE "PRODUCT_TAG" ( /* 상품태그 */
  "PROD_NO" integer NOT NULL /* 상품번호 */,
  "TAG_NO" integer NOT NULL /* 태그번호 */,
  CONSTRAINT "PRODUCT_TAG_pk" PRIMARY KEY ("PROD_NO", "TAG_NO"),
  CONSTRAINT "PRODUCT_TAG_product_tag_product" FOREIGN KEY ("PROD_NO") REFERENCES "PRODUCT" ("PROD_NO") ON DELETE CASCADE,
  CONSTRAINT "PRODUCT_TAG_product_tag_tag" FOREIGN KEY ("TAG_NO") REFERENCES "TAG" ("TAG_NO") ON DELETE CASCADE
);

CREATE TABLE "TAG" ( /* 태그 */
  "TAG_NO" integer NOT NULL /* 태그번호 */,
  "TAG_NM" varchar(100) NOT NULL /* 태그명 */,
  CONSTRAINT "TAG_pk" PRIMARY KEY ("TAG_NO"),
  CONSTRAINT "TAG_ak_tag_nm" UNIQUE ("TAG_NM")
);
