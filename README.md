# Timeline การส่ง Promotion

เว็บ: https://joliuss.github.io/promotion-timeline/

- `index.html` หน้าเว็บทั้งหมด
- `config.js` ที่อยู่ฐานข้อมูล (ไม่ใช่รหัสผ่าน)
- `db.js` ตัวเชื่อมฐานข้อมูล สร้างจาก `db.src.js` ด้วย `npx esbuild db.src.js --bundle --minify --format=iife --target=es2019 --outfile=db.js`
- `database.rules.json` กติกาของฐานข้อมูล: ประวัติเพิ่มได้อย่างเดียว แก้หรือลบไม่ได้ และลบข้อมูลทิ้งจากหน้าเว็บไม่ได้
