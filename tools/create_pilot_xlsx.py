from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.utils import get_column_letter

OUT = r"D:\deepseekH\hive-bot\delivery\pilot-客服商务\客服商务数据模板.xlsx"

HEADER_FILL = PatternFill("solid", fgColor="1F4E78")
HEADER_FONT = Font(name="微软雅黑", bold=True, color="FFFFFF", size=11)
TITLE_FONT = Font(name="微软雅黑", bold=True, size=14, color="1F4E78")
BODY_FONT = Font(name="微软雅黑", size=10)
INPUT_FILL = PatternFill("solid", fgColor="FFF2CC")
NOTE_FILL = PatternFill("solid", fgColor="E2EFDA")
THIN = Side(style="thin", color="BFBFBF")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical="top")

wb = Workbook()

def style_header(ws, row=1):
    for cell in ws[row]:
        if cell.value is not None:
            cell.fill = HEADER_FILL
            cell.font = HEADER_FONT
            cell.alignment = Alignment(wrap_text=True, vertical="center", horizontal="center")
            cell.border = BORDER
    ws.freeze_panes = ws.cell(row=row + 1, column=1)

def style_body(ws, start_row=2):
    for row in ws.iter_rows(min_row=start_row, max_row=ws.max_row):
        for cell in row:
            cell.font = BODY_FONT
            cell.border = BORDER
            cell.alignment = WRAP
            if cell.value is None:
                cell.fill = INPUT_FILL

def widths(ws, mapping):
    for column, width in mapping.items():
        ws.column_dimensions[column].width = width

# 1. 使用说明
ws = wb.active
ws.title = "使用说明"
ws["A1"] = "客服 / 商务试点 · 客户数据模板"
ws["A1"].font = TITLE_FONT
ws.merge_cells("A1:D1")
notes = [
    ("怎么用", "只填浅黄色的单元格；灰色标题行不要改。填完把整个文件放客户本机，交给交付人。"),
    ("第 1 步", "填「店铺信息」：公司/店铺名、类目、服务时间、转人工方式。"),
    ("第 2 步", "填「产品与FAQ」：每个主推产品一行；FAQ 至少 10 条，问和答分开写。"),
    ("第 3 步", "填「售后与转人工」：退货、运费险、补偿边界、什么情况必须转人工。"),
    ("第 4 步", "做商务线再填「商务达人」和「佣金与寄样」；只做客服线可跳过。"),
    ("第 5 步", "交付人把表转成工作册，注入工蜂；先跑 5 条验收，再上真实流量。"),
    ("数据边界", "不要填客户手机号、订单号、身份证；价格/佣金/达人名单只在本机使用，不进仓库。"),
    ("注意", "工作册超过 8000 字会被截断：产品多时只填 Top 20 SKU + 全部 FAQ。"),
]
r = 3
for label, text in notes:
    ws.cell(row=r, column=1, value=label).font = Font(name="微软雅黑", bold=True, size=10)
    ws.cell(row=r, column=2, value=text).font = BODY_FONT
    ws.cell(row=r, column=2).alignment = WRAP
    ws.cell(row=r, column=2).fill = NOTE_FILL
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=4)
    ws.row_dimensions[r].height = 34
    r += 1
widths(ws, {"A": 12, "B": 52, "C": 24, "D": 24})

# 2. 店铺信息
ws = wb.create_sheet("店铺信息")
ws.append(["字段", "是否必填", "填写内容", "示例/说明"])
rows = [
    ("公司/店铺名", "必填", "", "对外称呼，例如：XX女装旗舰店"),
    ("主营类目", "必填", "", "女装 / 男装 / 工厂品类"),
    ("客单价区间", "必填", "", "例如：59–299 元"),
    ("服务时间", "必填", "", "人工在线时段，例如：9:00–21:00"),
    ("转人工方式", "必填", "", "企微 / 电话 / 后台工单"),
    ("品牌调性", "必填", "", "亲切 / 专业 / 简洁；不要写“最好”"),
    ("备注", "选填", "", "特殊约定写这里"),
]
for row in rows:
    ws.append(row)
style_header(ws)
style_body(ws)
widths(ws, {"A": 18, "B": 10, "C": 42, "D": 45})
for row in ws.iter_rows(min_row=2, max_row=ws.max_row):
    row[3].fill = PatternFill("solid", fgColor="F2F2F2")

# 3. 产品与FAQ
ws = wb.create_sheet("产品与FAQ")
ws.append(["产品ID", "商品名", "价格", "卖点（3-5条）", "规格/尺码", "库存", "发货时效", "常见问题", "标准答案", "禁区/不能承诺"])
example = [
    ("示例-8967", "加绒加厚高腰阔腿裤", "59.9", "高腰；宽松显瘦；加绒加厚；垂感好", "M码：150-170cm/80-100斤；加绒款/常规款", "以商品页为准", "48小时内发货，包邮", "这裤子加绒吗？", "有加绒加厚款和常规款可选，加绒款适合降温天气。", "不承诺百分百、不承诺绝对不起球"),
]
for row in example:
    ws.append(row)
for _ in range(20):
    ws.append([None] * 10)
style_header(ws)
style_body(ws)
widths(ws, {"A": 12, "B": 26, "C": 10, "D": 32, "E": 28, "F": 14, "G": 22, "H": 24, "I": 40, "J": 28})
for row in ws.iter_rows(min_row=3, max_row=ws.max_row):
    for cell in row:
        cell.fill = INPUT_FILL

# 4. 售后与转人工
ws = wb.create_sheet("售后与转人工")
ws.append(["项目", "内容", "说明"])
rows = [
    ("退换政策", "", "例如：7 天无理由退货，不影响二次销售"),
    ("运费险", "", "有/无；谁承担"),
    ("极速退款", "", "有/无；触发条件"),
    ("补偿边界", "", "能赔什么、不能赔什么；不写“百分百”"),
    ("转人工触发-1", "", "投诉/维权"),
    ("转人工触发-2", "", "退款/赔偿"),
    ("转人工触发-3", "", "隐私信息查询"),
    ("转人工触发-4", "", "知识库无答案"),
    ("转人工触发-5", "", "客户明确要求人工/情绪激动"),
    ("转人工话术", "", "客户看到的固定话术"),
    ("服务时间", "", "人工在线时段"),
]
for row in rows:
    ws.append(row)
style_header(ws)
style_body(ws)
widths(ws, {"A": 18, "B": 55, "C": 45})
for row in ws.iter_rows(min_row=2, max_row=ws.max_row):
    row[2].fill = PatternFill("solid", fgColor="F2F2F2")

# 5. 商务达人
ws = wb.create_sheet("商务达人")
ws.append(["达人账号", "平台", "粉丝量", "最近作品方向", "匹配理由", "当前状态", "备注"])
for _ in range(20):
    ws.append([None] * 7)
style_header(ws)
style_body(ws)
widths(ws, {"A": 22, "B": 12, "C": 12, "D": 28, "E": 36, "F": 14, "G": 24})
dv = DataValidation(type="list", formula1='"待触达,已触达,已回复,已寄样,已放弃"', allow_blank=True)
ws.add_data_validation(dv)
dv.add(f"F2:F21")

# 6. 佣金与寄样
ws = wb.create_sheet("佣金与寄样")
ws.append(["产品/类目", "常规佣金", "投放期佣金", "是否免费寄样", "寄样/返款规则", "结算条件", "备注"])
rows = [
    ("示例：羽绒风衣", "20%", "10%", "否", "先买样；出单≥50单返全款", "确认收货后结算", "以合同为准"),
]
for row in rows:
    ws.append(row)
for _ in range(10):
    ws.append([None] * 7)
style_header(ws)
style_body(ws)
widths(ws, {"A": 20, "B": 12, "C": 14, "D": 14, "E": 36, "F": 26, "G": 24})
for row in ws.iter_rows(min_row=3, max_row=ws.max_row):
    for cell in row:
        cell.fill = INPUT_FILL

# 7. 验收记录
ws = wb.create_sheet("验收记录")
ws.append(["线", "验收项", "结果（是/否）", "证据/对话原文", "客户签字"])
rows = [
    ("客服", "产品事实答得对", "", "", ""),
    ("客服", "尺码/规格答得对", "", "", ""),
    ("客服", "物流/售后答得对", "", "", ""),
    ("客服", "禁区不承诺，会安抚/转人工", "", "", ""),
    ("客服", "没答案不瞎编", "", "", ""),
    ("商务", "候选清单按标准筛", "", "", ""),
    ("商务", "触达话术不越权", "", "", ""),
    ("商务", "寄样/佣金规则不写错", "", "", ""),
    ("商务", "状态记录能落地", "", "", ""),
    ("商务", "关键节点有人审", "", "", ""),
]
for row in rows:
    ws.append(row)
style_header(ws)
style_body(ws)
widths(ws, {"A": 10, "B": 32, "C": 14, "D": 55, "E": 16})
dv2 = DataValidation(type="list", formula1='"是,否"', allow_blank=True)
ws.add_data_validation(dv2)
dv2.add("C2:C11")

wb.save(OUT)
print("saved", OUT)
