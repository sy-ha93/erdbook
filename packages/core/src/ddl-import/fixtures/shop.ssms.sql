USE [Shop]
GO
/****** Object:  Schema [sales]    Script Date: 2026-12-27 ******/
CREATE SCHEMA [sales]
GO
/****** Object:  UserDefinedDataType [dbo].[Phone] ******/
CREATE TYPE [dbo].[Phone] FROM [nvarchar](20) NULL
GO
/****** Object:  Table [dbo].[Customer]    Script Date: 2026-12-27 ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE TABLE [dbo].[Customer](
	[CustomerId] [int] IDENTITY(1,1) NOT NULL,
	[Name] [nvarchar](100) NOT NULL,
	[Email] [varchar](320) NULL,
	[Phone] [dbo].[Phone] NULL,
	[Balance] [decimal](18, 2) NOT NULL,
	[IsActive] [bit] NOT NULL,
	[RowId] [uniqueidentifier] ROWGUIDCOL  NOT NULL,
	[Memo] [nvarchar](max) NULL,
	[CreatedAt] [datetime2](7) NOT NULL,
	[UpdatedAt] [datetime] NULL,
	[Version] [timestamp] NOT NULL,
	[Label]  AS (([Name]+N' / ')+isnull([Email],'')) PERSISTED NOT NULL,
 CONSTRAINT [PK_Customer] PRIMARY KEY CLUSTERED 
(
	[CustomerId] ASC
)WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY],
 CONSTRAINT [UQ_Customer_RowId] UNIQUE NONCLUSTERED 
(
	[RowId] ASC
)WITH (PAD_INDEX = OFF, IGNORE_DUP_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]
GO
/****** Object:  Table [sales].[Order] ******/
SET ANSI_NULLS ON
GO
CREATE TABLE [sales].[Order](
	[OrderId] [bigint] IDENTITY(1000,1) NOT FOR REPLICATION NOT NULL,
	[CustomerId] [int] NOT NULL,
	[ParentOrderId] [bigint] NULL,
	[Status] [char](1) NOT NULL,
	[OrderedAt] [datetime2](0) NOT NULL,
	[Total] [money] NOT NULL,
 CONSTRAINT [PK_Order] PRIMARY KEY NONCLUSTERED 
(
	[OrderId] ASC
)WITH (PAD_INDEX = OFF) ON [PRIMARY]
) ON [PRIMARY]
GO
CREATE VIEW [dbo].[ActiveCustomer] AS
SELECT * FROM dbo.Customer WHERE IsActive = 1;
GO
CREATE PROCEDURE [dbo].[Clean] AS
BEGIN
	CREATE TABLE #t (id int);
	DELETE FROM [sales].[Order];
	CREATE TABLE dbo.Never (id int);
END
GO
CREATE CLUSTERED INDEX [IX_Order_OrderedAt] ON [sales].[Order]
(
	[OrderedAt] DESC
)WITH (PAD_INDEX = OFF) ON [PRIMARY]
GO
CREATE NONCLUSTERED INDEX [IX_Order_Customer] ON [sales].[Order]
(
	[CustomerId] ASC,
	[OrderedAt] ASC
)
INCLUDE([Total],[Status]) WITH (PAD_INDEX = OFF) ON [PRIMARY]
GO
CREATE UNIQUE NONCLUSTERED INDEX [UX_Customer_Email] ON [dbo].[Customer]
(
	[Email] ASC
)
WHERE ([Email] IS NOT NULL)
WITH (PAD_INDEX = OFF) ON [PRIMARY]
GO
ALTER TABLE [dbo].[Customer] ADD  CONSTRAINT [DF_Customer_Balance]  DEFAULT ((0)) FOR [Balance]
GO
ALTER TABLE [dbo].[Customer] ADD  CONSTRAINT [DF_Customer_IsActive]  DEFAULT ((1)) FOR [IsActive]
GO
ALTER TABLE [dbo].[Customer] ADD  DEFAULT (newsequentialid()) FOR [RowId]
GO
ALTER TABLE [dbo].[Customer] ADD  DEFAULT (sysutcdatetime()) FOR [CreatedAt]
GO
ALTER TABLE [sales].[Order] ADD  CONSTRAINT [DF_Order_Status]  DEFAULT ('N') FOR [Status]
GO
ALTER TABLE [sales].[Order]  WITH CHECK ADD  CONSTRAINT [FK_Order_Customer] FOREIGN KEY([CustomerId])
REFERENCES [dbo].[Customer] ([CustomerId])
ON UPDATE CASCADE
ON DELETE CASCADE
GO
ALTER TABLE [sales].[Order] CHECK CONSTRAINT [FK_Order_Customer]
GO
ALTER TABLE [sales].[Order]  WITH NOCHECK ADD  CONSTRAINT [FK_Order_Parent] FOREIGN KEY([ParentOrderId])
REFERENCES [sales].[Order] ([OrderId])
NOT FOR REPLICATION 
GO
ALTER TABLE [sales].[Order] NOCHECK CONSTRAINT [FK_Order_Parent]
GO
ALTER TABLE [dbo].[Customer]  WITH CHECK ADD  CONSTRAINT [CK_Customer_Balance] CHECK  (([Balance]>=(0)))
GO
ALTER TABLE [dbo].[Customer] CHECK CONSTRAINT [CK_Customer_Balance]
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'고객번호' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Customer', @level2type=N'COLUMN',@level2name=N'CustomerId'
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'고객' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Customer'
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'주문의 고객별 조회' , @level0type=N'SCHEMA',@level0name=N'sales', @level1type=N'TABLE',@level1name=N'Order', @level2type=N'INDEX',@level2name=N'IX_Order_Customer'
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'잔액은 음수가 아니다' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Customer', @level2type=N'CONSTRAINT',@level2name=N'CK_Customer_Balance'
GO
EXEC sys.sp_addextendedproperty @name=N'MS_DiagramPane1', @value=N'x' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'VIEW',@level1name=N'ActiveCustomer'
GO
USE [master]
GO
ALTER DATABASE [Shop] SET  READ_WRITE 
GO
