const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const app = express();
const PORT = 3000;

// =====================================================
// SETUP FOLDER UPLOAD OTOMATIS
// =====================================================
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
    console.log('📁 Folder public/uploads/ berhasil dibuat.');
}

// =====================================================
// KONFIGURASI MULTER DENGAN VALIDASI KEAMANAN FILE
// =====================================================
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `bukti-${Date.now()}${ext}`);
    }
});

const fileFilter = (req, file, cb) => {
    const allowedExtensions = ['.jpg', '.jpeg', '.png'];
    const allowedMimeTypes = ['image/jpeg', 'image/png'];
    const ext = path.extname(file.originalname).toLowerCase();

    if (allowedExtensions.includes(ext) && allowedMimeTypes.includes(file.mimetype)) {
        cb(null, true); // Terima file
    } else {
        cb(new Error('INVALID_FILE_TYPE'), false); // Tolak file
    }
};

const upload = multer({
    storage,
    fileFilter,
    limits: { fileSize: 5 * 1024 * 1024 } // Maks 5MB
});

// =====================================================
// MIDDLEWARE
// =====================================================
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));
const dbPath = path.join(__dirname, 'db.json');

// =====================================================
// FUNGSI BACA TULIS DB YANG AMAN
// =====================================================
const getDb = () => JSON.parse(fs.readFileSync(dbPath, 'utf8'));
const saveDb = (data) => fs.writeFileSync(dbPath, JSON.stringify(data, null, 2));

// =====================================================
// HELPER: FUNGSI AUTO-TIMEOUT (checkExpiredBookings)
// =====================================================
const ONE_HOUR_MS = 3600000; // 1 jam = 3,600,000 ms

function normalizeRoomName(value = '') {
    return String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function findRoomForBooking(db, booking = {}) {
    if (!db || !db.rooms) return null;

    if (booking.roomId) {
        const byId = db.rooms.find(r => String(r.id) === String(booking.roomId));
        if (byId) return byId;
    }

    const target = normalizeRoomName(booking.roomType || booking.roomName || booking.room || '');
    if (!target) return null;

    return db.rooms.find(r => normalizeRoomName(r.name) === target) ||
        db.rooms.find(r => normalizeRoomName(r.name).includes(target) || target.includes(normalizeRoomName(r.name)));
}

function adjustRoomStock(room, delta) {
    if (!room) return null;
    const current = Number(room.stock || 0);
    room.stock = current + delta;
    if (room.stock < 0) room.stock = 0;
    return room;
}

function checkExpiredBookings() {
    const db = getDb();
    let changed = false;

    db.bookings.forEach(booking => {
        if (booking.status === 'Accepted' && booking.acceptedAt) {
            const elapsed = Date.now() - booking.acceptedAt;
            if (elapsed > ONE_HOUR_MS) {
                // Waktu habis → ubah ke Expired dan kembalikan stok
                booking.status = 'Expired';
                const room = findRoomForBooking(db, booking);
                if (room) {
                    adjustRoomStock(room, 1);
                    console.log(`⏰ Booking ID ${booking.id} EXPIRED. Stok ${room.name} dikembalikan.`);
                }
                changed = true;
            }
        }
    });

    if (changed) saveDb(db);
}

// =====================================================
// API AUTH
// =====================================================
app.post('/api/register', (req, res) => {
    const { username, password } = req.body;
    const db = getDb();
    if (db.users.find(u => u.username === username)) return res.status(400).json({ success: false, message: "User sudah ada" });
    db.users.push({ username, password, role: 'user' });
    saveDb(db);
    res.json({ success: true });
});

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    const db = getDb();
    const user = db.users.find(u => u.username === username && u.password === password);
    if (user) {
        res.json({ success: true, role: user.role, username: user.username });
    } else {
        res.status(401).json({ success: false });
    }
});

// =====================================================
// API ROOMS (dengan auto-timeout check)
// =====================================================
app.get('/api/rooms', (req, res) => {
    checkExpiredBookings(); // Jalankan cek expired dulu
    res.json(getDb().rooms);
});

app.post('/api/rooms', (req, res) => {
    const db = getDb();
    db.rooms.push({ id: Date.now().toString(), ...req.body, price: parseInt(req.body.price), stock: parseInt(req.body.stock) });
    saveDb(db);
    res.json({ success: true });
});

// =====================================================
// API BOOKINGS
// =====================================================

// GET semua booking untuk admin (dengan auto-timeout check)
app.get('/api/admin/bookings', (req, res) => {
    checkExpiredBookings(); // Jalankan cek expired dulu
    res.json(getDb().bookings);
});

// GET cek status booking berdasarkan nomor HP (dengan auto-timeout check)
app.get('/api/bookings/check', (req, res) => {
    checkExpiredBookings(); // Jalankan cek expired dulu
    const { phone } = req.query;
    if (!phone) return res.status(400).json({ success: false, message: 'Parameter phone diperlukan.' });

    const db = getDb();
    const userBookings = db.bookings.filter(b => b.phone === phone);
    res.json(userBookings);
});

// POST booking baru
app.post('/api/bookings', (req, res) => {
    const db = getDb();
    const room = findRoomForBooking(db, { roomType: req.body.roomType || req.body.roomName || req.body.room });
    const booking = { id: Date.now(), ...req.body, status: 'Pending' };

    if (room) {
        booking.roomId = room.id;
    }

    db.bookings.push(booking);
    saveDb(db);
    res.json({ success: true, bookingId: booking.id });
});

// PATCH accept booking oleh admin → tambah acceptedAt
app.patch('/api/admin/bookings/:id/accept', (req, res) => {
    const db = getDb();
    const booking = db.bookings.find(b => b.id == req.params.id);
    if (booking && booking.status === 'Pending') {
        const room = findRoomForBooking(db, booking);
        const stock = Number(room?.stock || 0);

        if (room && stock > 0) {
            adjustRoomStock(room, -1); // Stok berkurang
            booking.status = 'Accepted';
            booking.acceptedAt = Date.now(); // ← Catat waktu persetujuan
            booking.roomId = booking.roomId || room.id;
            saveDb(db);
            res.json({ success: true, message: 'Booking diterima.', stock: room.stock });
        } else {
            res.status(400).json({ success: false, message: "Stok habis atau tipe kamar tidak ditemukan." });
        }
    } else {
        res.status(400).json({ success: false, message: "Booking tidak valid atau sudah diproses." });
    }
});

// POST upload bukti pembayaran oleh user
app.post('/api/bookings/:id/pay', (req, res) => {
    upload.single('buktiTransfer')(req, res, (err) => {
        // Handle error dari multer (termasuk tipe file invalid)
        if (err) {
            if (err.message === 'INVALID_FILE_TYPE') {
                return res.status(400).json({ success: false, message: 'File tidak valid. Hanya gambar JPG/PNG yang diperbolehkan.' });
            }
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ success: false, message: 'Ukuran file terlalu besar. Maksimal 5MB.' });
            }
            return res.status(500).json({ success: false, message: 'Gagal mengunggah file.' });
        }

        if (!req.file) {
            return res.status(400).json({ success: false, message: 'File bukti transfer tidak ditemukan.' });
        }

        const db = getDb();
        const booking = db.bookings.find(b => b.id == req.params.id);

        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking tidak ditemukan.' });
        }

        // Cek lagi apakah sudah expired (double-check keamanan)
        if (booking.status === 'Accepted' && booking.acceptedAt) {
            if (Date.now() - booking.acceptedAt > ONE_HOUR_MS) {
                booking.status = 'Expired';
                const room = findRoomForBooking(db, booking);
                if (room) adjustRoomStock(room, 1);
                saveDb(db);
                // Hapus file yang sudah terlanjur diupload
                fs.unlinkSync(req.file.path);
                return res.status(400).json({ success: false, message: 'Sesi pembayaran telah habis (Expired). Silakan booking ulang.' });
            }
        }

        if (!['Pending', 'Accepted'].includes(booking.status)) {
            fs.unlinkSync(req.file.path);
            return res.status(400).json({ success: false, message: `Pembayaran tidak dapat dilakukan. Status booking saat ini: ${booking.status}` });
        }

        booking.status = 'Waiting Verification';
        booking.paymentProof = req.file.filename;
        saveDb(db);

        res.json({ success: true, message: 'Bukti transfer berhasil diunggah. Menunggu verifikasi admin.' });
    });
});

// POST verifikasi pembayaran oleh admin (approve/reject)
app.post('/api/bookings/:id/verify', (req, res) => {
    const { action } = req.body;
    if (!action || !['approve', 'reject'].includes(action)) {
        return res.status(400).json({ success: false, message: 'Action tidak valid. Gunakan "approve" atau "reject".' });
    }

    const db = getDb();
    const booking = db.bookings.find(b => b.id == req.params.id);

    if (!booking) return res.status(404).json({ success: false, message: 'Booking tidak ditemukan.' });
    if (booking.status !== 'Waiting Verification') {
        return res.status(400).json({ success: false, message: 'Booking ini tidak sedang menunggu verifikasi.' });
    }

    if (action === 'approve') {
        booking.status = 'Success';
        saveDb(db);
        res.json({ success: true, message: 'Pembayaran berhasil diverifikasi. Status: Success.' });
    } else {
        // Reject → kembalikan stok kamar
        booking.status = 'Rejected';
        const room = findRoomForBooking(db, booking);
        if (room) {
            adjustRoomStock(room, 1);
            console.log(`❌ Booking ID ${booking.id} REJECTED. Stok ${room.name} dikembalikan.`);
        }
        saveDb(db);
        res.json({ success: true, message: 'Pembayaran ditolak. Stok kamar dikembalikan.' });
    }
});

// DELETE booking
app.delete('/api/admin/bookings/:id', (req, res) => {
    const db = getDb();
    db.bookings = db.bookings.filter(b => b.id != req.params.id);
    saveDb(db);
    res.json({ success: true });
});

// =====================================================
// START SERVER
// =====================================================
app.listen(PORT, () => console.log(`🚀 Server GoSleep jalan di http://localhost:${PORT}`));