-- erdmaker DDL export
-- model: shop
-- dialect: sqlserver

CREATE TABLE [dbo].[ADDRESS] (
  [ADDR_NO] int NOT NULL,
  [CUST_NO] int NOT NULL,
  [ZIP_CD] nvarchar(10) NULL,
  [ADDR] nvarchar(200) NOT NULL,
  CONSTRAINT [ADDRESS_pk] PRIMARY KEY ([ADDR_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'주소', N'SCHEMA', N'dbo', N'TABLE', N'ADDRESS';
EXEC sys.sp_addextendedproperty N'MS_Description', N'주소번호', N'SCHEMA', N'dbo', N'TABLE', N'ADDRESS', N'COLUMN', N'ADDR_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객번호', N'SCHEMA', N'dbo', N'TABLE', N'ADDRESS', N'COLUMN', N'CUST_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'우편번호', N'SCHEMA', N'dbo', N'TABLE', N'ADDRESS', N'COLUMN', N'ZIP_CD';
EXEC sys.sp_addextendedproperty N'MS_Description', N'주소', N'SCHEMA', N'dbo', N'TABLE', N'ADDRESS', N'COLUMN', N'ADDR';

CREATE TABLE [dbo].[CATEGORY] (
  [CTGR_NO] int NOT NULL,
  [CTGR_NM] nvarchar(100) NOT NULL,
  [PARENT_CTGR_NO] int NULL,
  CONSTRAINT [CATEGORY_pk] PRIMARY KEY ([CTGR_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'카테고리', N'SCHEMA', N'dbo', N'TABLE', N'CATEGORY';
EXEC sys.sp_addextendedproperty N'MS_Description', N'카테고리번호', N'SCHEMA', N'dbo', N'TABLE', N'CATEGORY', N'COLUMN', N'CTGR_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'카테고리명', N'SCHEMA', N'dbo', N'TABLE', N'CATEGORY', N'COLUMN', N'CTGR_NM';
EXEC sys.sp_addextendedproperty N'MS_Description', N'상위카테고리번호', N'SCHEMA', N'dbo', N'TABLE', N'CATEGORY', N'COLUMN', N'PARENT_CTGR_NO';

CREATE TABLE [dbo].[CORPORATE_CUSTOMER] (
  [CUST_NO] int NOT NULL,
  [BIZ_REG_NO] nvarchar(10) NOT NULL,
  CONSTRAINT [CORPORATE_CUSTOMER_pk] PRIMARY KEY ([CUST_NO]),
  CONSTRAINT [CORPORATE_CUSTOMER_ak_biz_reg_no] UNIQUE ([BIZ_REG_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'법인고객', N'SCHEMA', N'dbo', N'TABLE', N'CORPORATE_CUSTOMER';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객번호', N'SCHEMA', N'dbo', N'TABLE', N'CORPORATE_CUSTOMER', N'COLUMN', N'CUST_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'사업자등록번호', N'SCHEMA', N'dbo', N'TABLE', N'CORPORATE_CUSTOMER', N'COLUMN', N'BIZ_REG_NO';

CREATE TABLE [dbo].[CUSTOMER] (
  [CUST_NO] int NOT NULL,
  [CUST_NM] nvarchar(100) NOT NULL,
  [CUST_TYPE_CD] nvarchar(1) NOT NULL,
  [EMAIL] nvarchar(320) NULL,
  CONSTRAINT [PK_CUSTOMER] PRIMARY KEY ([CUST_NO]),
  CONSTRAINT [UK_CUSTOMER_EMAIL] UNIQUE ([EMAIL])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객', N'SCHEMA', N'dbo', N'TABLE', N'CUSTOMER';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객번호', N'SCHEMA', N'dbo', N'TABLE', N'CUSTOMER', N'COLUMN', N'CUST_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객명', N'SCHEMA', N'dbo', N'TABLE', N'CUSTOMER', N'COLUMN', N'CUST_NM';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객유형코드', N'SCHEMA', N'dbo', N'TABLE', N'CUSTOMER', N'COLUMN', N'CUST_TYPE_CD';
EXEC sys.sp_addextendedproperty N'MS_Description', N'이메일', N'SCHEMA', N'dbo', N'TABLE', N'CUSTOMER', N'COLUMN', N'EMAIL';

CREATE TABLE [dbo].[ORDERS] (
  [ORD_NO] int NOT NULL,
  [CUST_NO] int NOT NULL,
  [SHIP_ADDR_NO] int NOT NULL,
  [BILL_ADDR_NO] int NULL,
  [ORD_DTM] datetime2 NOT NULL,
  [CREATED_AT] datetime2 NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  CONSTRAINT [ORDERS_pk] PRIMARY KEY ([ORD_NO])
);
CREATE INDEX [IX_ORDERS_CUST_DTM] ON [dbo].[ORDERS] ([CUST_NO], [ORD_DTM]);
EXEC sys.sp_addextendedproperty N'MS_Description', N'주문', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS';
EXEC sys.sp_addextendedproperty N'MS_Description', N'주문번호', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS', N'COLUMN', N'ORD_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객번호', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS', N'COLUMN', N'CUST_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'배송주소번호', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS', N'COLUMN', N'SHIP_ADDR_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'청구주소번호', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS', N'COLUMN', N'BILL_ADDR_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'주문일시', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS', N'COLUMN', N'ORD_DTM';
EXEC sys.sp_addextendedproperty N'MS_Description', N'생성일시', N'SCHEMA', N'dbo', N'TABLE', N'ORDERS', N'COLUMN', N'CREATED_AT';

CREATE TABLE [dbo].[ORDER_ITEM] (
  [ORD_NO] int NOT NULL,
  [LINE_NO] int NOT NULL,
  [PROD_NO] int NOT NULL,
  [QTY] int NOT NULL DEFAULT 1,
  [UNIT_PRICE] decimal(15,2) NOT NULL,
  CONSTRAINT [ORDER_ITEM_pk] PRIMARY KEY ([ORD_NO], [LINE_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'주문항목', N'SCHEMA', N'dbo', N'TABLE', N'ORDER_ITEM';
EXEC sys.sp_addextendedproperty N'MS_Description', N'주문번호', N'SCHEMA', N'dbo', N'TABLE', N'ORDER_ITEM', N'COLUMN', N'ORD_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'항목순번', N'SCHEMA', N'dbo', N'TABLE', N'ORDER_ITEM', N'COLUMN', N'LINE_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품번호', N'SCHEMA', N'dbo', N'TABLE', N'ORDER_ITEM', N'COLUMN', N'PROD_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'수량', N'SCHEMA', N'dbo', N'TABLE', N'ORDER_ITEM', N'COLUMN', N'QTY';
EXEC sys.sp_addextendedproperty N'MS_Description', N'단가', N'SCHEMA', N'dbo', N'TABLE', N'ORDER_ITEM', N'COLUMN', N'UNIT_PRICE';

CREATE TABLE [dbo].[PERSONAL_CUSTOMER] (
  [CUST_NO] int NOT NULL,
  [BIRTH_DT] date NULL,
  CONSTRAINT [PERSONAL_CUSTOMER_pk] PRIMARY KEY ([CUST_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'개인고객', N'SCHEMA', N'dbo', N'TABLE', N'PERSONAL_CUSTOMER';
EXEC sys.sp_addextendedproperty N'MS_Description', N'고객번호', N'SCHEMA', N'dbo', N'TABLE', N'PERSONAL_CUSTOMER', N'COLUMN', N'CUST_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'생년월일', N'SCHEMA', N'dbo', N'TABLE', N'PERSONAL_CUSTOMER', N'COLUMN', N'BIRTH_DT';

CREATE TABLE [dbo].[PRODUCT] (
  [PROD_NO] int NOT NULL,
  [PROD_NM] nvarchar(100) NOT NULL,
  [CTGR_NO] int NOT NULL,
  [PRICE] decimal(15,2) NOT NULL,
  [SPEC] nvarchar(max) NULL,
  CONSTRAINT [PRODUCT_pk] PRIMARY KEY ([PROD_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT';
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품번호', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT', N'COLUMN', N'PROD_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품명', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT', N'COLUMN', N'PROD_NM';
EXEC sys.sp_addextendedproperty N'MS_Description', N'카테고리번호', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT', N'COLUMN', N'CTGR_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'판매가', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT', N'COLUMN', N'PRICE';
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품사양', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT', N'COLUMN', N'SPEC';

CREATE TABLE [dbo].[PRODUCT_TAG] (
  [PROD_NO] int NOT NULL,
  [TAG_NO] int NOT NULL,
  CONSTRAINT [PRODUCT_TAG_pk] PRIMARY KEY ([PROD_NO], [TAG_NO])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품태그', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT_TAG';
EXEC sys.sp_addextendedproperty N'MS_Description', N'상품번호', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT_TAG', N'COLUMN', N'PROD_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'태그번호', N'SCHEMA', N'dbo', N'TABLE', N'PRODUCT_TAG', N'COLUMN', N'TAG_NO';

CREATE TABLE [dbo].[TAG] (
  [TAG_NO] int NOT NULL,
  [TAG_NM] nvarchar(100) NOT NULL,
  CONSTRAINT [TAG_pk] PRIMARY KEY ([TAG_NO]),
  CONSTRAINT [TAG_ak_tag_nm] UNIQUE ([TAG_NM])
);
EXEC sys.sp_addextendedproperty N'MS_Description', N'태그', N'SCHEMA', N'dbo', N'TABLE', N'TAG';
EXEC sys.sp_addextendedproperty N'MS_Description', N'태그번호', N'SCHEMA', N'dbo', N'TABLE', N'TAG', N'COLUMN', N'TAG_NO';
EXEC sys.sp_addextendedproperty N'MS_Description', N'태그명', N'SCHEMA', N'dbo', N'TABLE', N'TAG', N'COLUMN', N'TAG_NM';

ALTER TABLE [dbo].[ADDRESS]
  ADD CONSTRAINT [ADDRESS_customer_has_address] FOREIGN KEY ([CUST_NO])
  REFERENCES [dbo].[CUSTOMER] ([CUST_NO])
  ON DELETE CASCADE;

ALTER TABLE [dbo].[CATEGORY]
  ADD CONSTRAINT [CATEGORY_category_has_subcategory] FOREIGN KEY ([PARENT_CTGR_NO])
  REFERENCES [dbo].[CATEGORY] ([CTGR_NO]);

ALTER TABLE [dbo].[CORPORATE_CUSTOMER]
  ADD CONSTRAINT [CORPORATE_CUSTOMER_customer_is_corporate] FOREIGN KEY ([CUST_NO])
  REFERENCES [dbo].[CUSTOMER] ([CUST_NO]);

ALTER TABLE [dbo].[ORDERS]
  ADD CONSTRAINT [FK_ORDERS_CUSTOMER] FOREIGN KEY ([CUST_NO])
  REFERENCES [dbo].[CUSTOMER] ([CUST_NO])
  ON DELETE NO ACTION
  ON UPDATE NO ACTION;

ALTER TABLE [dbo].[ORDERS]
  ADD CONSTRAINT [ORDERS_order_bills_to] FOREIGN KEY ([BILL_ADDR_NO])
  REFERENCES [dbo].[ADDRESS] ([ADDR_NO])
  ON DELETE SET NULL;

ALTER TABLE [dbo].[ORDERS]
  ADD CONSTRAINT [ORDERS_order_ships_to] FOREIGN KEY ([SHIP_ADDR_NO])
  REFERENCES [dbo].[ADDRESS] ([ADDR_NO]);

ALTER TABLE [dbo].[ORDER_ITEM]
  ADD CONSTRAINT [ORDER_ITEM_order_contains_item] FOREIGN KEY ([ORD_NO])
  REFERENCES [dbo].[ORDERS] ([ORD_NO])
  ON DELETE CASCADE;

ALTER TABLE [dbo].[ORDER_ITEM]
  ADD CONSTRAINT [ORDER_ITEM_product_ordered_as_item] FOREIGN KEY ([PROD_NO])
  REFERENCES [dbo].[PRODUCT] ([PROD_NO]);

ALTER TABLE [dbo].[PERSONAL_CUSTOMER]
  ADD CONSTRAINT [PERSONAL_CUSTOMER_customer_is_personal] FOREIGN KEY ([CUST_NO])
  REFERENCES [dbo].[CUSTOMER] ([CUST_NO]);

ALTER TABLE [dbo].[PRODUCT]
  ADD CONSTRAINT [PRODUCT_category_classifies_product] FOREIGN KEY ([CTGR_NO])
  REFERENCES [dbo].[CATEGORY] ([CTGR_NO]);

ALTER TABLE [dbo].[PRODUCT_TAG]
  ADD CONSTRAINT [PRODUCT_TAG_product_tag_product] FOREIGN KEY ([PROD_NO])
  REFERENCES [dbo].[PRODUCT] ([PROD_NO])
  ON DELETE CASCADE;

ALTER TABLE [dbo].[PRODUCT_TAG]
  ADD CONSTRAINT [PRODUCT_TAG_product_tag_tag] FOREIGN KEY ([TAG_NO])
  REFERENCES [dbo].[TAG] ([TAG_NO])
  ON DELETE CASCADE;
