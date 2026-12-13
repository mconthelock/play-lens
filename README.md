# คู่มือการใช้งาน PlayLens (Visual Data-Driven Testing Tool)

**PlayLens** คือเครื่องมือช่วยทดสอบระบบเว็บและกรอกฟอร์มอัตโนมัติด้วยข้อมูลจากไฟล์ Excel พร้อมหน้าจอ **Live Preview** และแผงตรวจสอบ **Network / Console** แบบเรียลไทม์ ช่วยให้ทีมงานเทสได้หลายเคสต่อเนื่องและ Export ผลลัพธ์ (Pass/Fail พร้อมภาพหน้าจอตอนเกิด Error) ออกมาเป็นรายงานได้ทันที

---

## 1. ภาพรวมหน้าจอการใช้งาน

หน้าจอ PlayLens แบ่งออกเป็น 3 ส่วนหลัก:
1. **Top Control Bar (แถบควบคุมด้านบน):**
   * **Target URL:** ใส่ URL ของหน้าเว็บที่ต้องการทดสอบ
   * **Preview URL:** เปิดหน้าเว็บเพื่อตรวจสอบสถานะตอนโหลด (`onload`) โดยไม่ต้องใช้ไฟล์ Excel
   * **Scan Form → Excel:** ให้ระบบสแกนช่องกรอกทั้งหมดบนหน้าเว็บแล้วดาวน์โหลดเป็นไฟล์ Excel Template อัตโนมัติ
   * **Test Files:** จัดการไฟล์แนบ (`storage/uploads/`) สำหรับใช้กับ Action `upload`
   * **Load Session / Save Session As:** โหลดหรือบันทึก Cookie/Login ค้างไว้เพื่อไม่ต้อง Login ซ้ำ
   * **Auto-Login Before Jump (พับเก็บได้):** ตั้งค่าล็อกอินอัตโนมัติก่อนกระโดดไปหน้า Target URL
   * **Run Test / Stop / Export Report:** เริ่มรันเทส, หยุดกลางคัน, และดาวน์โหลดรายงานผลเทส `.xlsx`
2. **Live Preview (ฝั่งซ้าย):** แสดงภาพหน้าจอ Browser จริงแบบเรียลไทม์ พร้อมกรอบไฮไลต์สีแดง (ขณะกรอก/คลิก) และสีเขียว (ขณะตรวจ Assert ผ่าน)
3. **Inspector Panel (ฝั่งขวา):**
   * **Steps:** แสดงลำดับการทำงานและผล Pass/Fail ของแต่ละ Step
   * **Network:** ดักจับ API (XHR/Fetch) พร้อม Status Code และกดดู Response JSON ได้
   * **Console:** แสดง Log และ Error จากหน้าเว็บเป้าหมาย

---

## 2. ขั้นตอนการใช้งานตั้งแต่เริ่มต้นจนจบ

### ขั้นตอนที่ 1: ตรวจสอบหน้าเว็บและ Login ครั้งแรก (Preview URL + Auto-Login)
1. วาง URL ของหน้าฟอร์มที่ต้องการทดสอบในช่อง **Target URL** (เช่น `http://localhost:8080/form/admin/formmaster/detail/`)
2. **กรณีหน้าเว็บต้อง Login ก่อน:**
   * กดเปิดแถบ **Auto-Login Before Jump (Optional)**
   * กรอก **Login URL** *(เว้นว่างได้หากเว็บ Redirect ไปหน้า Login เอง)*, **Username**, และ **Password**
   * *(หมายเหตุ: ระบบจะจำค่า URL และ Username ไว้ในเบราว์เซอร์เมื่อกด Refresh แต่จะ**ไม่เก็บรหัสผ่าน**เพื่อความปลอดภัย)*
3. กดปุ่ม **Preview URL**
4. ระบบจะล็อกอินให้โดยอัตโนมัติ กระโดดไปยังหน้า Target URL และ**บันทึก Session ให้อัตโนมัติ** (เช่น `auto_localhost_8080`) พร้อมสลับ Dropdown **Load Session** ไปเลือก Session นั้นให้ทันที
   * ในรอบถัดไป ไม่ต้องกรอกรหัสผ่านซ้ำ เพียงเลือก Session เดิมไว้ได้เลย

---

### ขั้นตอนที่ 2: สร้างไฟล์ Excel Template อัตโนมัติ (Scan Form)
1. ตรวจสอบว่าช่อง **Target URL** และ **Load Session** ถูกต้องแล้ว
2. กดปุ่ม **Scan Form → Excel**
3. ระบบจะเข้าไปสแกนช่องกรอกทั้งหมดบนหน้าเว็บ (รวมถึง **Select2**, **Flatpickr**, และช่อง **Upload File**) แล้วดาวน์โหลดไฟล์ `playlens-scanned-template.xlsx` ออกมาให้

---

### ขั้นตอนที่ 3: เตรียมข้อมูลในไฟล์ Excel (2 Sheets)
ไฟล์ Excel ของ PlayLens ประกอบด้วย 2 Sheets:

#### 1) Sheet `Steps` (โครงสร้างขั้นตอนของฟอร์ม)
กำหนดว่าแต่ละช่องอยู่ที่ Selector ไหน และต้องทำ Action อะไร:
* `field_key`: ชื่อคอลัมน์สำหรับเชื่อมกับ Sheet `TestCases` (ปุ่ม `click` สามารถเว้นว่างได้)
* `selector`: CSS Selector ของ Element (เช่น `#emp_id`, `button[type="submit"]`)
* `action`: ประเภทคำสั่ง (ดูตาราง Action ด้านล่าง)
* `default_value`: ค่าเริ่มต้นที่จะใช้เมื่อช่องใน `TestCases` ถูกเว้นว่าง
* `description`: คำอธิบายช่อง

#### 2) Sheet `TestCases` (ชุดข้อมูลสำหรับเทสหลายเคส)
เพิ่มแถวได้ไม่จำกัดตามจำนวนเคสที่ต้องการทดสอบ:
* `case_id`: รหัสเคส (เช่น `TC01`, `TC02`)
* `case_name`: ชื่อเคส (เช่น `บันทึกข้อมูลครบถ้วน`, `ไม่กรอกรหัสพนักงาน`)
* `enabled`: ใส่ `Y` เพื่อรันเคสนี้ หรือใส่ `N` เพื่อข้ามชั่วคราว
* คอลัมน์ถัดไป: ตรงกับ `field_key` ใน Sheet `Steps` เพื่อใส่ข้อมูลของแต่ละเคส

---

### ขั้นตอนที่ 4: จัดการไฟล์แนบ (กรณีฟอร์มมีช่องอัปโหลดไฟล์)
1. กดปุ่ม **Test Files** บนแถบด้านบน
2. อัปโหลดไฟล์ตัวอย่างที่ต้องการใช้เทส (เช่น `invoice_01.pdf`, `slip.jpg`)
3. กดปุ่ม **Copy** ชื่อไฟล์ แล้วนำไปวางในคอลัมน์ของ Sheet `TestCases`
   * กรณีแนบ 1 ไฟล์: `invoice_01.pdf`
   * กรณีแนบหลายไฟล์ (`multiple`): ใส่คั่นด้วยคอมมา เช่น `invoice_01.pdf, slip.jpg`

---

### ขั้นตอนที่ 5: รันการทดสอบและ Export รายงาน (Run & Export Report)
1. เลือกไฟล์ Excel ที่เตรียมไว้ในช่องอัปโหลดไฟล์ Excel
2. ปรับ **SlowMo (ms)** หากต้องการให้กรอกช้าลงเพื่อดูการทำงานบน Live Preview ชัดขึ้น (เช่น `300` หรือ `500`)
3. กดปุ่ม **Run Test** แล้วติดตามการทำงานแบบเรียลไทม์ (สามารถกด **Stop** เพื่อหยุดกลางคันได้ทุกเมื่อ)
4. เมื่อรันจบ ปุ่ม **Export Report (X/Y Pass)** จะปลดล็อกให้กดดาวน์โหลดเป็นไฟล์ `.xlsx` ซึ่งประกอบด้วย:
   * **Sheet `Summary`:** สรุปผลภาพรวม (Target URL, เวลาที่รัน, อัตราการผ่าน %, สถานะ Pass/Fail รายเคส และ Error Message)
   * **Sheet `StepDetails`:** รายละเอียดทุก Step พร้อมระยะเวลาที่ใช้ และ**ฝังภาพ Screenshot ณ จุดที่เกิด Error** ในคอลัมน์ `Screenshot` สำหรับทุก Step ที่ Fail

---

## 3. ตารางคู่มือ Action ทั้งหมดที่รองรับ

| Action | ใช้กับ Element / Widget | ตัวอย่าง `selector` | ตัวอย่างค่า (`TestCases` / `default_value`) | หมายเหตุ |
| :--- | :--- | :--- | :--- | :--- |
| **`fill`** | `<input>`, `<textarea>` | `#emp_id`, `input[name="remark"]` | `EMP001` | ล้างค่าเก่าแล้วพิมพ์ค่าใหม่ |
| **`click`** | ปุ่ม, Radio, ลิงก์ | `button[type="submit"]`, `button:has-text("บันทึก")` | *(เว้นว่าง)* | กดคลิก Element |
| **`select`** | `<select>` มาตรฐาน | `#dept_id` | `IT` หรือ `แผนกไอที` | เลือกจาก `value` หรือข้อความ |
| **`select2`** | Select2 แบบข้อมูลคงที่ | `#category_id` *(ชี้ที่ `<select>` ตัวจริง)* | `CAT01` หรือ `อุปกรณ์สำนักงาน` | เซ็ตค่าผ่าน jQuery และยิง `change` อัตโนมัติ |
| **`select2_ajax`** | Select2 ที่ค้นหาผ่าน API | `#customer_id` *(ชี้ที่ `<select>` ตัวจริง)* | `CUS-009` | เปิด Dropdown → พิมพ์ค้นหา → รอ API → คลิกเลือก |
| **`flatpickr`** | ช่องวันที่ Flatpickr | `#start_date` | `2026-12-15` | **แนะนำให้จัด Format เซลล์ใน Excel เป็น Text** |
| **`upload`** | `<input type="file">` | `#attachment` | `slip.jpg` หรือ `a.pdf, b.jpg` | อ้างอิงชื่อไฟล์ใน **Test Files** |
| **`check`** | `<input type="checkbox">` | `#agree_terms` | *(เว้นว่าง)* | ติ๊กถูก |
| **`uncheck`** | `<input type="checkbox">` | `#send_email` | *(เว้นว่าง)* | เอาติ๊กถูกออก |
| **`wait`** | รอเวลา (มิลลิวินาที) | *(เว้นว่างได้)* | `1000` | ค่าเริ่มต้น `500` ms |
| **`assert_text`** | ตรวจข้อความ / Toast / Alert | `.swal2-title` *(หรือเว้นว่างเพื่อเช็กทั้งหน้า)* | `บันทึกข้อมูลสำเร็จ` | รอสูงสุด 10 วินาที (ผ่านไฮไลต์สีเขียว) |
| **`assert_url`** | ตรวจ URL หลัง Redirect | *(เว้นว่างได้)* | `/form/admin/list` | รอสูงสุด 10 วินาทีจน URL มีข้อความที่กำหนด |

---

## 4. การแก้ไขปัญหาเบื้องต้น (Troubleshooting)

* **สแกนฟอร์มแล้วได้ช่องของหน้า Login แทน:** ตรวจสอบว่าได้เลือก **Load Session** ที่ยังไม่หมดอายุ หรือกรอกข้อมูลใน **Auto-Login Before Jump** ครบถ้วนแล้วก่อนกด Scan
* **วันที่ใน Flatpickr เพี้ยนตอนรัน:** ตรวจสอบในไฟล์ Excel ว่าเซลล์วันที่ไม่ได้ถูก Excel แปลงเป็นรูปแบบ Date อัตโนมัติ ให้ตั้ง Format เซลล์เป็น **Text** (หรือพิมพ์เครื่องหมาย `'` นำหน้า เช่น `'2026-12-15`)
* **Action `upload` แจ้งว่าไม่พบไฟล์:** ตรวจสอบว่าได้อัปโหลดไฟล์นั้นผ่านปุ่ม **Test Files** แล้ว และสะกดชื่อไฟล์รวมนามสกุลใน Excel ตรงกันทุกตัวอักษร
* **Session หมดอายุ:** เปิดแถบ **Auto-Login Before Jump** กรอกรหัสผ่านแล้วกด **Preview URL** ใหม่ ระบบจะอัปเดต Session ทับให้อัตโนมัติ