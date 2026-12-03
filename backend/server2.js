const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const express = require('express');
const sql = require('mssql');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(express.json());

// 1. DEFINE DB CONFIG IMMEDIATELY
const dbConfig = {
  // Agar .env fail ho jaye, toh yeh directly in values ko use kar lega
  user: process.env.DB_USER || 'mridul',
  password: process.env.DB_PASSWORD || 'Thakur@007',
  server: process.env.DB_SERVER || '208.91.199.99',
  database: process.env.DB_NAME || 'uvtecgxh_sms',
  options: {
    encrypt: false, 
    trustServerCertificate: true
  }
};

// 2. TEST CONNECTION ON STARTUP
sql.connect(dbConfig).then(() => {
  console.log('Connected to MSSQL Database: uvtecgxh_sms successfully!');
}).catch(err => {
  console.error('CRITICAL: Database connection failed on startup:', err.message);
});

const JWT_SECRET = process.env.JWT_SECRET || 'tarwani_super_secret_key_2026';
// ==========================================
// AUTH TOKEN MIDDLEWARE (SECURED)
// ==========================================
const authenticateToken = (req, res, next) => {
    // 1. Allow Preflight (CORS)
    if (req.method === 'OPTIONS') return next();
    
    // 2. Safely check for token
    const token = req.headers['x-access-token'] || req.headers['authorization'];
    
    // 3. Reject if no token is found
    if (!token) {
        return res.status(401).json({ error: "Access Denied. No token provided." });
    }
    
    // 4. Verify Token strictly
    jwt.verify(token.replace('Bearer ', ''), JWT_SECRET, (err, user) => {
        if (err) {
            // 🔥 This tells the frontend the session is officially dead
            return res.status(401).json({ error: "Session expired or invalid. Please log in again." });
        }
        req.user = user;
        next();
    });
};

// ==========================================
// AUTHENTICATION ROUTES (PRODUCTION DB LOGIN)
// ==========================================
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required' });
    }

    try {
        const pool = await sql.connect(dbConfig);

        // Fetch user by username only (never compare passwords in SQL)
        const result = await pool.request()
            .input('username', sql.VarChar, username)
            .query(`
                SELECT UserID, Username, Role, Password, PasswordHash, IsActive
                FROM mridul.Users 
                WHERE Username = @username
            `);

        if (result.recordset.length === 0) {
            return res.status(401).json({ error: 'Invalid username or password' });
        }

        const user = result.recordset[0];

        // 1. Block deactivated accounts
        if (user.IsActive === false || user.IsActive === 0) {
            return res.status(403).json({ error: 'Account is deactivated. Contact Admin.' });
        }

// 2. Verify password (bcrypt first, then safe fallback to legacy Password)
        let isPasswordValid = false;

        if (user.PasswordHash && user.PasswordHash.trim().startsWith('$2')) {
            isPasswordValid = await bcrypt.compare(password, user.PasswordHash.trim());
        }

        if (!isPasswordValid && user.Password) {
            isPasswordValid = (password === user.Password.trim());
        }
        if (!isPasswordValid) {
            return res.status(401).json({ error: 'Invalid username or password' });
        }
        // 3. Issue 8-hour JWT
        const token = jwt.sign(
            { userId: user.UserID, role: user.Role, username: user.Username },
            JWT_SECRET,
            { expiresIn: '8h' }
        );

        return res.status(200).json({
            message: 'Login successful',
            token,
            user: { username: user.Username, role: user.Role }
        });

    } catch (err) {
        console.error('Login Error:', err);
        res.status(500).json({ error: 'Internal server error during login' });
    }
});
//to protect all routes
app.use('/api', authenticateToken);

// ==========================================
// ADMIN AUTHORIZATION MIDDLEWARE
// ==========================================
const requireAdmin = (req, res, next) => {
    if (!req.user || (req.user.role !== 'Admin' && req.user.role !== 'Master Admin')) {
        return res.status(403).json({ error: 'Forbidden: Admin access required.' });
    }
    next();
};

// ==========================================
// ADMIN: SET OR UPDATE MONTHLY SALES TARGET
// ==========================================
app.post('/api/dashboard/target', async (req, res) => {
    // 1. Role-Based Authorization Check
    if (req.user.role !== 'Admin' && req.user.role !== 'Master Admin') {
        return res.status(403).json({ error: 'Forbidden: Only Admins can set monthly targets.' });
    }

    const { targetMonth, targetAmount } = req.body;

    // 2. Input Validation
    if (!targetMonth || !/^\d{4}-\d{2}$/.test(targetMonth)) {
        return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM.' });
    }
    const parsedAmount = Number(targetAmount);
    if (!parsedAmount || parsedAmount <= 0) {
        return res.status(400).json({ error: 'Target amount must be a positive number.' });
    }

    try {
        const pool = await sql.connect(dbConfig);

        // 3. Atomic UPSERT (Update if month exists, otherwise Insert)
        await pool.request()
            .input('month', sql.VarChar(7), targetMonth)
            .input('amount', sql.Decimal(18, 2), parsedAmount)
            .query(`
                IF EXISTS (SELECT 1 FROM mridul.SalesTargets WHERE TargetMonth = @month)
                BEGIN
                    UPDATE mridul.SalesTargets
                    SET TargetAmount = @amount
                    WHERE TargetMonth = @month
                END
                ELSE
                BEGIN
                    INSERT INTO mridul.SalesTargets (TargetMonth, TargetAmount)
                    VALUES (@month, @amount)
                END
            `);

        res.status(200).json({
            message: `Monthly target for ${targetMonth} updated successfully.`,
            targetMonth,
            targetAmount: parsedAmount
        });
    } catch (err) {
        console.error('Error saving monthly target:', err);
        res.status(500).json({ error: 'Failed to save monthly target.' });
    }
});

// ==========================================
// DASHBOARD STATS AGGREGATOR (RESILIENT)
// ==========================================
app.get('/api/dashboard/stats', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);

        const safeQuery = async (label, queryStr, fallback = null, inputs = []) => {
            try {
                const request = pool.request();
                inputs.forEach(({ name, type, value }) => request.input(name, type, value));
                const result = await request.query(queryStr);
                return result.recordset;
            } catch (err) {
                console.warn(`⚠️ Dashboard query failed [${label}]:`, err.message);
                return fallback;
            }
        };

        // 1. Pending Sales Orders (Fixed: SalesOrderHeader)
        const salesRes = await safeQuery(
            'pendingSales',
            `SELECT COUNT(*) as count 
             FROM mridul.SalesOrderHeader 
             WHERE Status = 'Pending' OR Status IS NULL`
        );

        // 2. Active Production Orders
        const prodRes = await safeQuery(
            'activeProduction',
            `SELECT COUNT(*) as count 
             FROM mridul.ProductionOrder 
             WHERE Status IS NULL OR Status <> 'Completed'`
        );

        // 3. Pending Purchase Orders
        const poRes = await safeQuery(
            'pendingPurchases',
            `SELECT COUNT(*) as count 
             FROM mridul.PurchaseOrderHeader 
             WHERE Status = 'Pending'`
        );

        // 4. Low Stock Alerts
        const stockRes = await safeQuery(
            'lowStockItems',
            `SELECT TOP 5 ProductName, ClosingBalance 
             FROM mridul.ProductMaster 
             WHERE ClosingBalance <= 50 
             ORDER BY ClosingBalance ASC`,
            []
        );

        // 5. Monthly Sales Target
        const currentMonthString = new Date().toISOString().slice(0, 7);
        const targetRes = await safeQuery(
            'monthlyTarget',
            `SELECT TargetAmount FROM mridul.SalesTargets WHERE TargetMonth = @month`,
            [],
            [{ name: 'month', type: sql.VarChar, value: currentMonthString }]
        );
        const monthlyTarget = targetRes && targetRes.length > 0 ? Number(targetRes[0].TargetAmount) : 0;

        // 6. Monthly Achieved Revenue (Fixed: Header + Details Join)
        const achievedRes = await safeQuery(
            'monthlyAchieved',
            `SELECT ISNULL(SUM(d.Quantity * d.Rate), 0) as Achieved 
             FROM mridul.SalesOrderHeader h
             INNER JOIN mridul.SalesOrderDetails d ON h.SO_ID = d.SO_ID
             WHERE YEAR(h.OrderDate) = YEAR(GETDATE()) 
               AND MONTH(h.OrderDate) = MONTH(GETDATE())`
        );
        const achievedAmount = achievedRes ? Number(achievedRes[0].Achieved) : 0;

        // 7. Today's Sales & Revenue (Fixed: DISTINCT Order Count + Line Item Sum)
        const todaySalesRes = await safeQuery(
            'todaySales',
            `SELECT 
                COUNT(DISTINCT h.SO_ID) as TodayCount, 
                ISNULL(SUM(d.Quantity * d.Rate), 0) as TodayRevenue 
             FROM mridul.SalesOrderHeader h
             LEFT JOIN mridul.SalesOrderDetails d ON h.SO_ID = d.SO_ID
             WHERE CAST(h.OrderDate AS DATE) = CAST(GETDATE() AS DATE)`
        );

        // 8. Active Tanks (Tanks currently holding liquid stock)
        const tanksRes = await safeQuery(
            'activeTanks',
            `SELECT COUNT(*) as count 
             FROM mridul.TankMaster 
             WHERE ISNULL(CurrentStock, 0) > 0`
        );

        // 9. Today's Production Yield (Finished Goods Received Today)
        const yieldRes = await safeQuery(
            'yieldToday',
            `SELECT ISNULL(SUM(ProducedQuantity), 0) as YieldToday 
             FROM mridul.FinishedGoodsReceipt 
             WHERE CAST(ReceiptDate AS DATE) = CAST(GETDATE() AS DATE)`
        );

        // 10. Today's Stock Issuances (Materials Issued to Factory Today)
        const issualRes = await safeQuery(
            'pendingIssuances',
            `SELECT COUNT(*) as count 
             FROM mridul.IssualHeader 
             WHERE CAST(IssueDate AS DATE) = CAST(GETDATE() AS DATE)`
        );

        let percentage = monthlyTarget > 0 ? Math.round((achievedAmount / monthlyTarget) * 100) : 0;
        if (percentage > 100) percentage = 100;

        res.status(200).json({
            pendingSales: salesRes ? salesRes[0].count : 0,
            activeProduction: prodRes ? prodRes[0].count : 0,
            pendingPurchases: poRes ? poRes[0].count : 0,
            lowStockItems: stockRes || [],
            monthlyTarget,
            targetPercentage: percentage,
            achievedFormatted: `₹${(achievedAmount / 100000).toFixed(2)}L / ₹${(monthlyTarget / 100000).toFixed(2)}L`,
            salesToday: todaySalesRes ? todaySalesRes[0].TodayCount : 0,
            todayRevenue: todaySalesRes ? Number(todaySalesRes[0].TodayRevenue) : 0,
            activeTanks: tanksRes ? tanksRes[0].count : 0,
            yieldToday: yieldRes ? Number(yieldRes[0].YieldToday) : 0,
            pendingIssuances: issualRes ? issualRes[0].count : 0
        });

    } catch (err) {
        console.error('CRITICAL Dashboard Error:', err);
        res.status(500).json({ error: 'Database connection failed', details: err.message });
    }
});

// ==========================================
// REPORTS & ANALYTICS API (FOR EXCEL / CSV)
// ==========================================
app.get('/api/reports/:type', async (req, res) => {
    const { type } = req.params;
    const { from, to } = req.query;

    // Default date range: start of current month to today
    const today = new Date().toISOString().slice(0, 10);
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const fromDate = from || firstOfMonth;
    const toDate = to || today;

    try {
        const pool = await sql.connect(dbConfig);
        const request = pool.request()
            .input('fromDate', sql.Date, fromDate)
            .input('toDate', sql.Date, toDate);

        let query = '';

        switch (type) {
            case 'sales':
                query = `
                    SELECT 
                        h.SONumber AS [SO Number],
                        CONVERT(VARCHAR(10), h.OrderDate, 120) AS [Order Date],
                        ISNULL(c.PartyName, 'Unknown') AS [Customer],
                        ISNULL(p.ProductName, 'Unknown') AS [Product],
                        d.Quantity AS [Qty],
                        d.Rate AS [Unit Rate],
                        (d.Quantity * d.Rate) AS [Line Total],
                        ISNULL(h.Status, 'Pending') AS [Status]
                    FROM mridul.SalesOrderHeader h
                    INNER JOIN mridul.SalesOrderDetails d ON h.SO_ID = d.SO_ID
                    LEFT JOIN mridul.PartyMaster c ON h.CustomerID = c.PartyID
                    LEFT JOIN mridul.ProductMaster p ON d.ProductID = p.ProductID
                    WHERE CAST(h.OrderDate AS DATE) BETWEEN @fromDate AND @toDate
                    ORDER BY h.OrderDate DESC, h.SO_ID DESC
                `;
                break;

            case 'stock':
                query = `
                    SELECT 
                        p.ProductID AS [Product ID],
                        p.ProductName AS [Product Name],
                        ISNULL(b.BrandName, '—') AS [Brand],
                        ISNULL(p.MaterialType, 'Finished Good') AS [Material Type],
                        ISNULL(p.ItemState, 'Solid') AS [State],
                        ISNULL(p.UnitOfMeasure, 'Pcs') AS [UOM],
                        ISNULL(p.ClosingBalance, 0) AS [Current Stock],
                        CASE 
                            WHEN ISNULL(p.ClosingBalance, 0) <= 50 THEN 'LOW STOCK'
                            ELSE 'OK'
                        END AS [Stock Status]
                    FROM mridul.ProductMaster p
                    LEFT JOIN mridul.BrandMaster b ON p.BrandID = b.BrandID
                    ORDER BY p.ClosingBalance ASC, p.ProductName ASC
                `;
                break;

            case 'production':
                query = `
                    SELECT 
                        CONVERT(VARCHAR(10), fg.ReceiptDate, 120) AS [Date],
                        'PRD-' + CAST(fg.ProductionOrderID AS VARCHAR) AS [Production Order],
                        ISNULL(p.ProductName, 'Unknown') AS [Product],
                        ISNULL(fg.ProducedQuantity, 0) AS [Good Yield],
                        ISNULL(fg.WastageQuantity, 0) AS [Wastage],
                        ISNULL(fg.LoggedBy, 'System') AS [Logged By]
                    FROM mridul.FinishedGoodsReceipt fg
                    LEFT JOIN mridul.ProductMaster p ON fg.ProductID = p.ProductID
                    WHERE CAST(fg.ReceiptDate AS DATE) BETWEEN @fromDate AND @toDate
                    ORDER BY fg.ReceiptDate DESC
                `;
                break;

            case 'purchases':
                query = `
                    SELECT 
                        pr.GRN_Number AS [GRN Number],
                        CONVERT(VARCHAR(10), pr.ReceiptDate, 120) AS [Receipt Date],
                        ISNULL(v.PartyName, 'Unknown') AS [Vendor],
                        ISNULL(p.ProductName, 'Unknown') AS [Product],
                        pr.ReceivedQty AS [Received Qty],
                        ISNULL(t.TankName, 'Warehouse') AS [Storage],
                        ISNULL(pr.InvoiceNo, '—') AS [Invoice No],
                        ISNULL(pr.VehicleNo, '—') AS [Vehicle No],
                        ISNULL(pr.ReceivedBy, 'System') AS [Received By]
                    FROM mridul.PurchaseReceiving pr
                    LEFT JOIN mridul.PartyMaster v ON pr.VendorID = v.PartyID
                    LEFT JOIN mridul.ProductMaster p ON pr.ProductID = p.ProductID
                    LEFT JOIN mridul.TankMaster t ON pr.TankID = t.TankID
                    WHERE CAST(pr.ReceiptDate AS DATE) BETWEEN @fromDate AND @toDate
                    ORDER BY pr.ReceiptDate DESC
                `;
                break;

            default:
                return res.status(400).json({ error: 'Invalid report type.' });
        }

        const result = await request.query(query);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error(`Report Error [${type}]:`, err.message);
        res.status(500).json({ error: 'Failed to generate report', details: err.message });
    }
});

// ==========================================
// BRAND / ITEM WISE DISPATCH HISTORY REPORT
// ==========================================
app.post('/api/reports/dispatch-history', async (req, res) => {
    const { from, to, productIds } = req.body;

    const today = new Date().toISOString().slice(0, 10);
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const fromDate = from || firstOfMonth;
    const toDate = to || today;

    // Sanitize productIds into a safe integer array
    const cleanIds = Array.isArray(productIds)
        ? productIds.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id))
        : [];

    if (cleanIds.length === 0) {
        return res.status(200).json({
            rows: [],
            totalOpeningBalance: 0,
            totalDispatchMade: 0
        });
    }

    try {
        const pool = await sql.connect(dbConfig);
        const idList = cleanIds.join(','); // Safe: strictly validated integers above

        // 1. Fetch filtered dispatch rows
        const rowsRes = await pool.request()
            .input('fromDate', sql.Date, fromDate)
            .input('toDate', sql.Date, toDate)
            .query(`
                SELECT 
                    d.DispatchID,
                    'DC-' + CAST(d.DispatchID AS VARCHAR) AS DispatchNo,
                    CONVERT(VARCHAR(10), d.DispatchDate, 120) AS DispatchDate,
                    so.SONumber,
                    ISNULL(c.PartyName, 'Customer') AS CustomerName,
                    ISNULL(b.BrandName, '—') AS BrandName,
                    ISNULL(p.ProductName, 'Unknown') AS ProductName,
                    ISNULL(d.DispatchedQty, 0) AS DispatchedQty,
                    ISNULL(d.VehicleNumber, 'N/A') AS VehicleNumber,
                    ISNULL(d.DispatchedBy, 'System') AS DispatchedBy
                FROM mridul.SalesDispatch d
                INNER JOIN mridul.SalesOrderHeader so ON d.SO_ID = so.SO_ID
                INNER JOIN mridul.ProductMaster p ON d.ProductID = p.ProductID
                LEFT JOIN mridul.BrandMaster b ON p.BrandID = b.BrandID
                LEFT JOIN mridul.PartyMaster c ON so.CustomerID = c.PartyID
                WHERE CAST(d.DispatchDate AS DATE) BETWEEN @fromDate AND @toDate
                  AND d.ProductID IN (${idList})
                ORDER BY d.DispatchDate DESC, d.DispatchID DESC
            `);

        // 2. Calculate Total Opening Balance for selected items
        const balanceRes = await pool.request().query(`
            SELECT ISNULL(SUM(ISNULL(ClosingBalance, 0)), 0) AS TotalBalance
            FROM mridul.ProductMaster
            WHERE ProductID IN (${idList})
        `);

        const rows = rowsRes.recordset || [];
        const totalDispatchMade = rows.reduce((sum, r) => sum + Number(r.DispatchedQty || 0), 0);
        const totalOpeningBalance = Number(balanceRes.recordset[0]?.TotalBalance || 0);

        res.status(200).json({
            rows,
            totalOpeningBalance,
            totalDispatchMade
        });
    } catch (err) {
        console.error('Dispatch History Report Error:', err.message);
        res.status(500).json({ error: 'Failed to load dispatch history report.' });
    }
});

// ==========================================
// DAILY PRODUCTION & DESPATCH SUMMARY REPORT
// ==========================================
app.get('/api/reports/daily-summary', async (req, res) => {
    const targetDate = req.query.date || new Date().toISOString().slice(0, 10);

    try {
        const pool = await sql.connect(dbConfig);

        // Safely ensure PaymentRaised column exists on FinishedGoodsReceipt
        await pool.request().query(`
            IF COL_LENGTH('mridul.FinishedGoodsReceipt', 'PaymentRaised') IS NULL
            BEGIN
                ALTER TABLE mridul.FinishedGoodsReceipt
                ADD PaymentRaised BIT NOT NULL DEFAULT 0
            END
        `);

        // 1. Daily Production Detail
        const prodRes = await pool.request()
            .input('targetDate', sql.Date, targetDate)
            .query(`
                SELECT 
                    fg.ReceiptID AS PackingNo,
                    ISNULL(p.ProductName, 'Unknown Box') AS BoxName,
                    ISNULL(p.UnitOfMeasure, 'N.A.') AS UnitSize,
                    ISNULL(fg.PaymentRaised, 0) AS PaymentRaised,
                    ISNULL(fg.ProducedQuantity, 0) AS Qty
                FROM mridul.FinishedGoodsReceipt fg
                LEFT JOIN mridul.ProductMaster p ON fg.ProductID = p.ProductID
                WHERE CAST(fg.ReceiptDate AS DATE) = @targetDate
                ORDER BY fg.ReceiptID DESC
            `);

        // 2. Today's Dispatch List (Grouped by Box Name & Unit)
        const dispRes = await pool.request()
            .input('targetDate', sql.Date, targetDate)
            .query(`
                SELECT 
                    ISNULL(p.ProductName, 'Unknown Box') AS BoxName,
                    ISNULL(p.UnitOfMeasure, 'N.A.') AS UnitSize,
                    ISNULL(SUM(d.DispatchedQty), 0) AS Qty
                FROM mridul.SalesDispatch d
                LEFT JOIN mridul.ProductMaster p ON d.ProductID = p.ProductID
                WHERE CAST(d.DispatchDate AS DATE) = @targetDate
                GROUP BY p.ProductName, p.UnitOfMeasure
                ORDER BY p.ProductName ASC
            `);

        const productionDetails = prodRes.recordset || [];
        const dispatchList = dispRes.recordset || [];

        const totalProductionQty = productionDetails.reduce((sum, r) => sum + Number(r.Qty || 0), 0);
        const totalDispatchQty = dispatchList.reduce((sum, r) => sum + Number(r.Qty || 0), 0);
        const totalPaymentRaised = productionDetails.filter((r) => Boolean(r.PaymentRaised)).length;

        res.status(200).json({
            date: targetDate,
            productionDetails,
            dispatchList,
            totalProductionQty,
            totalDispatchQty,
            totalPaymentRaised
        });
    } catch (err) {
        console.error('Daily Summary Report Error:', err.message);
        res.status(500).json({ error: 'Failed to load daily production & despatch summary.' });
    }
});

// Toggle Payment Checkbox for a Packing Entry
app.post('/api/reports/daily-summary/toggle-payment/:receiptId', async (req, res) => {
    const receiptId = parseInt(req.params.receiptId, 10);
    const { isPaid } = req.body;

    if (isNaN(receiptId)) {
        return res.status(400).json({ error: 'Invalid Packing/Receipt ID.' });
    }

    try {
        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('receiptId', sql.Int, receiptId)
            .input('isPaid', sql.Bit, isPaid ? 1 : 0)
            .query(`
                UPDATE mridul.FinishedGoodsReceipt
                SET PaymentRaised = @isPaid
                WHERE ReceiptID = @receiptId
            `);

        res.status(200).json({ message: 'Payment status updated.' });
    } catch (err) {
        console.error('Toggle Payment Error:', err.message);
        res.status(500).json({ error: 'Failed to update payment status.' });
    }
});

// ==========================================
// EMPLOYEE WAGES ENTRY & HISTORY REPORT
// ==========================================

// Helper: Ensure EmployeeWages table exists
const ensureWagesTable = async (pool) => {
    await pool.request().query(`
        IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[mridul].[EmployeeWages]'))
        BEGIN
            CREATE TABLE mridul.EmployeeWages (
                WageID INT IDENTITY(1,1) PRIMARY KEY,
                WorkDate DATE NOT NULL DEFAULT CAST(GETDATE() AS DATE),
                EmployeeID INT NOT NULL,
                ProductID INT NULL,
                PackedQty DECIMAL(18, 2) NOT NULL DEFAULT 0,
                RatePerUnit DECIMAL(18, 2) NOT NULL DEFAULT 0,
                OtherCharges DECIMAL(18, 2) NOT NULL DEFAULT 0,
                Remarks VARCHAR(255) NULL,
                LoggedBy VARCHAR(100) NULL,
                CreatedAt DATETIME DEFAULT GETDATE()
            )
        END
    `);
};

// 1. POST: Log a Daily Packing Wage Entry
app.post('/api/wages', async (req, res) => {
    const { workDate, employeeId, productId, packedQty, ratePerUnit, otherCharges, remarks } = req.body;
    const loggedBy = (req.user && req.user.username) || 'System';

    if (!employeeId || packedQty === undefined || ratePerUnit === undefined) {
        return res.status(400).json({ error: 'Employee, Packed Qty, and Rate are required.' });
    }

    try {
        const pool = await sql.connect(dbConfig);
        await ensureWagesTable(pool);

        await pool.request()
            .input('workDate', sql.Date, workDate || new Date().toISOString().slice(0, 10))
            .input('employeeId', sql.Int, parseInt(employeeId, 10))
            .input('productId', sql.Int, productId ? parseInt(productId, 10) : null)
            .input('packedQty', sql.Decimal(18, 2), Number(packedQty) || 0)
            .input('ratePerUnit', sql.Decimal(18, 2), Number(ratePerUnit) || 0)
            .input('otherCharges', sql.Decimal(18, 2), Number(otherCharges) || 0)
            .input('remarks', sql.VarChar(255), remarks || '')
            .input('loggedBy', sql.VarChar(100), loggedBy)
            .query(`
                INSERT INTO mridul.EmployeeWages 
                (WorkDate, EmployeeID, ProductID, PackedQty, RatePerUnit, OtherCharges, Remarks, LoggedBy)
                VALUES (@workDate, @employeeId, @productId, @packedQty, @ratePerUnit, @otherCharges, @remarks, @loggedBy)
            `);

        res.status(201).json({ message: 'Wage entry recorded successfully!' });
    } catch (err) {
        console.error('Error saving wage entry:', err.message);
        res.status(500).json({ error: 'Failed to save wage entry.' });
    }
});

// 2. POST: Run Employee Wages History Report (Detailed or Consolidated)
app.post('/api/reports/employee-wages', async (req, res) => {
    const { from, to, employeeIds, consolidated } = req.body;

    const today = new Date().toISOString().slice(0, 10);
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const fromDate = from || firstOfMonth;
    const toDate = to || today;

    const cleanIds = Array.isArray(employeeIds)
        ? employeeIds.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id))
        : [];

    if (cleanIds.length === 0) {
        return res.status(200).json({
            rows: [],
            totalPackedQty: 0,
            totalPackingAmount: 0,
            totalOtherCharges: 0,
            amountPayable: 0
        });
    }

    try {
        const pool = await sql.connect(dbConfig);
        await ensureWagesTable(pool);

        const idList = cleanIds.join(',');
        const request = pool.request()
            .input('fromDate', sql.Date, fromDate)
            .input('toDate', sql.Date, toDate);

        let query = '';
        if (consolidated) {
            query = `
                SELECT 
                    e.PartyID AS EmployeeID,
                    ISNULL(e.PartyName, 'Unknown') AS EmployeeName,
                    COUNT(w.WageID) AS EntriesCount,
                    ISNULL(SUM(w.PackedQty), 0) AS PackedQty,
                    ISNULL(SUM(w.PackedQty * w.RatePerUnit), 0) AS PackingAmount,
                    ISNULL(SUM(w.OtherCharges), 0) AS OtherCharges,
                    ISNULL(SUM((w.PackedQty * w.RatePerUnit) + w.OtherCharges), 0) AS AmountPayable
                FROM mridul.EmployeeWages w
                INNER JOIN mridul.PartyMaster e ON w.EmployeeID = e.PartyID
                WHERE w.WorkDate BETWEEN @fromDate AND @toDate
                  AND w.EmployeeID IN (${idList})
                GROUP BY e.PartyID, e.PartyName
                ORDER BY e.PartyName ASC
            `;
        } else {
            query = `
                SELECT 
                    w.WageID,
                    CONVERT(VARCHAR(10), w.WorkDate, 120) AS WorkDate,
                    ISNULL(e.PartyName, 'Unknown') AS EmployeeName,
                    ISNULL(p.ProductName, 'General Packing') AS ProductName,
                    ISNULL(w.PackedQty, 0) AS PackedQty,
                    ISNULL(w.RatePerUnit, 0) AS RatePerUnit,
                    ISNULL(w.PackedQty * w.RatePerUnit, 0) AS PackingAmount,
                    ISNULL(w.OtherCharges, 0) AS OtherCharges,
                    ISNULL((w.PackedQty * w.RatePerUnit) + w.OtherCharges, 0) AS AmountPayable,
                    ISNULL(w.Remarks, '') AS Remarks
                FROM mridul.EmployeeWages w
                INNER JOIN mridul.PartyMaster e ON w.EmployeeID = e.PartyID
                LEFT JOIN mridul.ProductMaster p ON w.ProductID = p.ProductID
                WHERE w.WorkDate BETWEEN @fromDate AND @toDate
                  AND w.EmployeeID IN (${idList})
                ORDER BY w.WorkDate DESC, w.WageID DESC
            `;
        }

        const result = await request.query(query);
        const rows = result.recordset || [];

        const totalPackedQty = rows.reduce((s, r) => s + Number(r.PackedQty || 0), 0);
        const totalPackingAmount = rows.reduce((s, r) => s + Number(r.PackingAmount || 0), 0);
        const totalOtherCharges = rows.reduce((s, r) => s + Number(r.OtherCharges || 0), 0);
        const amountPayable = rows.reduce((s, r) => s + Number(r.AmountPayable || 0), 0);

        res.status(200).json({
            rows,
            totalPackedQty,
            totalPackingAmount,
            totalOtherCharges,
            amountPayable
        });
    } catch (err) {
        console.error('Employee Wages Report Error:', err.message);
        res.status(500).json({ error: 'Failed to load employee wages report.' });
    }
});

// ==========================================
// PRODUCT MOVEMENT REPORT (IN / OUT LEDGER)
// ==========================================
app.post('/api/reports/product-movement', async (req, res) => {
    const { from, to, productIds } = req.body;

    const today = new Date().toISOString().slice(0, 10);
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const fromDate = from || firstOfMonth;
    const toDate = to || today;

    const cleanIds = Array.isArray(productIds)
        ? productIds.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id))
        : [];

    if (cleanIds.length === 0) {
        return res.status(200).json({
            rows: [],
            totalInward: 0,
            totalOutward: 0,
            netMovement: 0
        });
    }

    try {
        const pool = await sql.connect(dbConfig);
        const idList = cleanIds.join(','); // Safe: strictly validated integers

        const result = await pool.request()
            .input('fromDate', sql.Date, fromDate)
            .input('toDate', sql.Date, toDate)
            .query(`
                WITH Movements AS (
                    -- 1. INWARD: Purchase Receiving (GRN)
                    SELECT 
                        pr.ReceiptDate AS MoveDate,
                        pr.ProductID,
                        'Purchase GRN' AS MovementType,
                        ISNULL(pr.GRN_Number, 'GRN') AS RefNo,
                        CAST(ISNULL(pr.ReceivedQty, 0) AS DECIMAL(18,2)) AS InQty,
                        CAST(0 AS DECIMAL(18,2)) AS OutQty,
                        ISNULL(pr.ReceivedBy, 'System') AS LoggedBy
                    FROM mridul.PurchaseReceiving pr
                    WHERE CAST(pr.ReceiptDate AS DATE) BETWEEN @fromDate AND @toDate
                      AND pr.ProductID IN (${idList})

                    UNION ALL

                    -- 2. INWARD: Production Finished Goods Receipt
                    SELECT 
                        fg.ReceiptDate AS MoveDate,
                        fg.ProductID,
                        'Production Yield' AS MovementType,
                        ISNULL(fg.ReceiptNo, 'FGR-' + CAST(fg.ReceiptID AS VARCHAR)) AS RefNo,
                        CAST(ISNULL(fg.ProducedQuantity, 0) AS DECIMAL(18,2)) AS InQty,
                        CAST(0 AS DECIMAL(18,2)) AS OutQty,
                        ISNULL(fg.LoggedBy, 'System') AS LoggedBy
                    FROM mridul.FinishedGoodsReceipt fg
                    WHERE CAST(fg.ReceiptDate AS DATE) BETWEEN @fromDate AND @toDate
                      AND fg.ProductID IN (${idList})

                    UNION ALL

                    -- 3. OUTWARD: Stock Issuance to Factory Floor
                    SELECT 
                        ih.IssueDate AS MoveDate,
                        id.ProductID,
                        'Stock Issual (' + ISNULL(ih.Department, 'Floor') + ')' AS MovementType,
                        ISNULL(ih.IssueNumber, 'ISS-' + CAST(ih.IssueID AS VARCHAR)) AS RefNo,
                        CAST(0 AS DECIMAL(18,2)) AS InQty,
                        CAST(ISNULL(id.Quantity, 0) AS DECIMAL(18,2)) AS OutQty,
                        ISNULL(ih.IssuedBy, 'System') AS LoggedBy
                    FROM mridul.IssualDetails id
                    INNER JOIN mridul.IssualHeader ih ON id.IssueID = ih.IssueID
                    WHERE CAST(ih.IssueDate AS DATE) BETWEEN @fromDate AND @toDate
                      AND id.ProductID IN (${idList})

                    UNION ALL

                    -- 4. OUTWARD: Sales Dispatch
                    SELECT 
                        sd.DispatchDate AS MoveDate,
                        sd.ProductID,
                        'Sales Dispatch' AS MovementType,
                        'DC-' + CAST(sd.DispatchID AS VARCHAR) AS RefNo,
                        CAST(0 AS DECIMAL(18,2)) AS InQty,
                        CAST(ISNULL(sd.DispatchedQty, 0) AS DECIMAL(18,2)) AS OutQty,
                        ISNULL(sd.DispatchedBy, 'System') AS LoggedBy
                    FROM mridul.SalesDispatch sd
                    WHERE CAST(sd.DispatchDate AS DATE) BETWEEN @fromDate AND @toDate
                      AND sd.ProductID IN (${idList})
                )
                SELECT 
                    CONVERT(VARCHAR(10), m.MoveDate, 120) AS MoveDate,
                    ISNULL(b.BrandName, '—') AS BrandName,
                    ISNULL(p.ProductName, 'Unknown') AS ItemName,
                    m.MovementType,
                    m.RefNo,
                    m.InQty,
                    m.OutQty,
                    ISNULL(p.ClosingBalance, 0) AS CurrentStock,
                    m.LoggedBy
                FROM Movements m
                INNER JOIN mridul.ProductMaster p ON m.ProductID = p.ProductID
                LEFT JOIN mridul.BrandMaster b ON p.BrandID = b.BrandID
                ORDER BY m.MoveDate DESC, m.RefNo DESC
            `);

        const rows = result.recordset || [];
        const totalInward = rows.reduce((s, r) => s + Number(r.InQty || 0), 0);
        const totalOutward = rows.reduce((s, r) => s + Number(r.OutQty || 0), 0);

        res.status(200).json({
            rows,
            totalInward,
            totalOutward,
            netMovement: totalInward - totalOutward
        });
    } catch (err) {
        console.error('Product Movement Report Error:', err.message);
        res.status(500).json({ error: 'Failed to load product movement report.' });
    }
});

// ==========================================
// ROLE ALLOCATION & SECURITY ROUTES
// ==========================================
// Fetch all system users
app.get('/api/users/roles', requireAdmin, async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        // Exclude passwords from the SELECT statement for security
        const result = await pool.request().query(`
            SELECT UserID, Username, fullName, Role, IsActive
            FROM mridul.Users
            ORDER BY Role, Username
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error("Error fetching users:", err);
        res.status(500).json({ error: 'Failed to fetch user roles' });
    }
});

// Update a specific user's role (POST Tunneling bypass)
app.post('/api/users/roles/edit/:id', requireAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { newRole } = req.body;

        if (!newRole) {
            return res.status(400).json({ error: 'New role is required' });
        }

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .input('role', sql.VarChar, newRole)
            .query(`
                UPDATE mridul.Users 
                SET Role = @role 
                WHERE UserID = @id
            `);

        if (result.rowsAffected[0] === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        res.status(200).json({ message: 'Role updated successfully' });
    } catch (err) {
        console.error("Error updating role:", err);
        res.status(500).json({ error: 'Failed to update user role' });
    }
});

// ==========================================
// USER MANAGEMENT ROUTES (ADMIN ONLY)
// ==========================================

// 1. POST: Create a New Employee Account
app.post('/api/users', requireAdmin, async (req, res) => {
    const { username, password, role, fullName } = req.body;

    if (!username || !password || !role || !fullName) {
        return res.status(400).json({ error: 'All fields are required' });
    }

    try {
        // Securely hash the password before saving it to the database
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('username', sql.VarChar, username)
            .input('passwordHash', sql.VarChar, hashedPassword)
            .input('role', sql.VarChar, role)
            .input('fullName', sql.VarChar, fullName)
            .query(`
                INSERT INTO mridul.Users (Username, PasswordHash, Role, fullName, IsActive)
                VALUES (@username, @passwordHash, @role, @fullName, 1)
            `);

        res.status(201).json({ message: 'User account created successfully!' });
    } catch (err) {
        console.error('Error creating user:', err);
        if (err.number === 2627) {
            return res.status(400).json({ error: 'Username already exists.' });
        }
        res.status(500).json({ error: 'Failed to create user account' });
    }
});

// 2. GET: Fetch all active users (excluding passwords for security)
app.get('/api/users', requireAdmin, async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query(`
            SELECT UserID, Username, fullName, Role, IsActive 
            FROM mridul.Users 
            ORDER BY Role, Username
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('Error fetching users:', err);
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});

// 3. PUT: Toggle User Active Status (Soft Delete)
app.post('/api/users/toggle-status/:id', requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { isActive } = req.body;

    try {
        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('userId', sql.Int, id)
            .input('isActive', sql.Bit, isActive ? 1 : 0)
            .query(`
                UPDATE mridul.Users 
                SET IsActive = @isActive 
                WHERE UserID = @userId
            `);

        res.status(200).json({ message: 'User status updated successfully' });
    } catch (err) {
        console.error('Error toggling user status:', err);
        res.status(500).json({ error: 'Failed to update user status' });
    }
});

// ==========================================
// EXECUTIVE DASHBOARD ROUTES
// ==========================================
app.get('/api/dashboard-stats', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        
        // We run multiple queries simultaneously for maximum speed
        const [salesRes, purchaseRes, productionRes, lowStockRes] = await Promise.all([
            pool.request().query(`SELECT COUNT(*) as count FROM mridul.SalesOrderHeader WHERE Status = 'Pending'`),
            pool.request().query(`SELECT COUNT(*) as count FROM mridul.PurchaseOrderHeader WHERE Status = 'Pending'`),
            pool.request().query(`SELECT COUNT(*) as count FROM mridul.ProductionOrder WHERE Status = 'In Progress'`),
            pool.request().query(`SELECT ProductName, ClosingBalance FROM mridul.ProductMaster WHERE ClosingBalance <= 50 ORDER BY ClosingBalance ASC`)
        ]);

        res.status(200).json({
            pendingSales: salesRes.recordset[0].count,
            pendingPurchases: purchaseRes.recordset[0].count,
            activeProduction: productionRes.recordset[0].count,
            lowStockItems: lowStockRes.recordset
        });
    } catch (err) {
        console.error('Error fetching dashboard stats:', err);
        // EXPOSING THE REAL ERROR:
        res.status(500).json({ 
            error: 'Failed to load dashboard statistics', 
            sqlError: err.message // This will reveal if it's a login, network, or query issue
        });
    }
});


// ==========================================
// MASTER MANAGEMENT ROUTES
// ==========================================
// 1. POST: Create a new Designation
app.post('/api/designations', async (req, res) => {
    try {
        const { designationName } = req.body; 
        
        if (!designationName) {
            return res.status(400).json({ error: 'Designation Name is required' });
        }

        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('name', sql.VarChar, designationName) 
            // FIXED: Added 'mridul.' schema prefix
            .query('INSERT INTO mridul.DesignationMaster (DesignationName) VALUES (@name)');

        res.status(201).json({ message: 'Designation created successfully!' });
    } catch (err) {
        console.error('Error creating designation:', err);
        res.status(500).json({ error: 'Failed to create designation' });
    }
});

// 2. GET: Fetch all Designations
app.get('/api/designations', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        // FIXED: Added 'mridul.' schema prefix
        const result = await pool.request().query('SELECT * FROM mridul.DesignationMaster');
        
        res.status(200).json(result.recordset); 
    } catch (err) {
        console.error('Error fetching designations:', err);
        res.status(500).json({ error: 'Failed to fetch designations' });
    }
});

// Update an existing designation (EDIT)
app.post('/api/designations/edit/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { designationName } = req.body;
        
        if (!designationName) return res.status(400).json({ error: 'Designation name is required' });

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .input('name', sql.VarChar, designationName)
            .query('UPDATE mridul.DesignationMaster SET DesignationName = @name WHERE DesignationID = @id');
        
        if (result.rowsAffected[0] === 0) return res.status(404).json({ error: 'Designation not found' });
        res.status(200).json({ message: 'Designation updated successfully!' });
    } catch (err) { 
        res.status(500).json({ error: 'Failed to update designation' }); 
    }
});

// Delete a designation (DELETE)
app.post('/api/designations/delete/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .query('DELETE FROM mridul.DesignationMaster WHERE DesignationID = @id');
        
        if (result.rowsAffected[0] === 0) return res.status(404).json({ error: 'Designation not found' });
        res.status(200).json({ message: 'Designation deleted successfully!' });
    } catch (err) { 
        // This will trigger if the designation is tied to an employee in PartyMaster via a Foreign Key
        res.status(500).json({ error: 'Failed to delete designation. Ensure no employees are assigned to this role first.' }); 
    }
});

// ==========================================
// BRAND MASTER ROUTES
// ==========================================
app.post('/api/brands', async (req, res) => {
    try {
        const { brandName } = req.body;
        if (!brandName) return res.status(400).json({ error: 'Brand Name is required' });

        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('name', sql.VarChar, brandName)
            .query('INSERT INTO mridul.BrandMaster (BrandName) VALUES (@name)');
        res.status(201).json({ message: 'Brand created successfully!' });
    } catch (err) { res.status(500).json({ error: 'Failed to create brand' }); }
});

app.get('/api/brands', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query('SELECT * FROM mridul.BrandMaster');
        res.status(200).json(result.recordset);
    } catch (err) { res.status(500).json({ error: 'Failed to fetch brands' }); }
});

// Update an existing brand (EDIT)
app.post('/api/brands/edit/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { brandName } = req.body;
        
        if (!brandName) return res.status(400).json({ error: 'Brand name is required' });

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .input('name', sql.VarChar, brandName)
            .query('UPDATE mridul.BrandMaster SET BrandName = @name WHERE BrandID = @id');
        
        if (result.rowsAffected[0] === 0) return res.status(404).json({ error: 'Brand not found' });
        res.status(200).json({ message: 'Brand updated successfully!' });
    } catch (err) { 
        res.status(500).json({ error: 'Failed to update brand' }); 
    }
});

// Delete a brand (DELETE)
app.post('/api/brands/delete/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .query('DELETE FROM mridul.BrandMaster WHERE BrandID = @id');
        
        if (result.rowsAffected[0] === 0) return res.status(404).json({ error: 'Brand not found' });
        res.status(200).json({ message: 'Brand deleted successfully!' });
    } catch (err) { 
        res.status(500).json({ error: 'Failed to delete brand. It is likely tied to existing products.' }); 
    }
});

// // ==========================================
// // PRODUCTION BATCH ENTRY ROUTES
// // ==========================================

// // 1. Load Pending Items for a specific Master Order
// app.get('/api/production/order/:orderNo', async (req, res, next) => {
//     if (/^\d+$/.test(req.params.orderNo)) return next();

//     try {
//         const { orderNo } = req.params;
//         const pool = await sql.connect(dbConfig);
        
//         // Fetch Master Order
//         const orderResult = await pool.request()
//             .input('orderNo', sql.VarChar, orderNo)
//             .query(`SELECT * FROM mridul.ProductionOrders WHERE OrderNo = @orderNo`);
            
//         if (orderResult.recordset.length === 0) {
//             return res.status(404).json({ error: 'Order not found' });
//         }
        
//         const order = orderResult.recordset[0];

//         // Fetch Items linked to this order that are NOT fully completed
//         const itemsResult = await pool.request()
//             .input('orderId', sql.Int, order.OrderID)
//             .query(`
//                 SELECT i.ItemID, i.ProductID, p.ProductName, i.QtyRequired, i.QtyCompleted, i.ItemStatus
//                 FROM mridul.ProductionItems i
//                 INNER JOIN mridul.ProductMaster p ON i.ProductID = p.ProductID
//                 WHERE i.OrderID = @orderId AND i.ItemStatus = 'Pending'
//             `);

//         res.status(200).json({ order, items: itemsResult.recordset });
//     } catch (err) {
//         console.error("Error loading order:", err);
//         res.status(500).json({ error: 'Server error loading order' });
//     }
// });

// // 2. Generate Batch and Update Partial Fulfillments
// app.post('/api/production/batch/create', async (req, res) => {
//     try {
//         // Point 9 Implementation: Auto-logging the user from the JWT token
//         const processedBy = req.user ? req.user.username : 'UnknownUser';
//         const { OrderID, items } = req.body;
        
//         if (!OrderID || !items || items.length === 0) {
//             return res.status(400).json({ error: 'Invalid batch data' });
//         }

//         // Generate a unique Batch No (e.g., BATCH-1704234567)
//         const batchNo = `BATCH-${Date.now()}`;
//         const pool = await sql.connect(dbConfig);
        
//         // Start a SQL Transaction to ensure data integrity
//         const transaction = new sql.Transaction(pool);
//         await transaction.begin();

//         try {
//             const request = new sql.Request(transaction);
            
//             for (const item of items) {
//                 // A. Insert into ProductionBatches (The Execution Log)
//                 await request
//                     .input('orderId_' + item.ItemID, sql.Int, OrderID)
//                     .input('batchNo_' + item.ItemID, sql.VarChar, batchNo)
//                     .input('productId_' + item.ItemID, sql.Int, item.ProductID)
//                     .input('qty_' + item.ItemID, sql.Decimal(18,2), item.QtyProduced)
//                     .input('user_' + item.ItemID, sql.VarChar, processedBy)
//                     .query(`
//                         INSERT INTO mridul.ProductionBatches (OrderID, BatchNo, ProductID, QtyProduced, ProcessedBy)
//                         VALUES (@orderId_${item.ItemID}, @batchNo_${item.ItemID}, @productId_${item.ItemID}, @qty_${item.ItemID}, @user_${item.ItemID})
//                     `);

//                 // B. Update QtyCompleted in the original ProductionItems list
//                 await request
//                     .input('itemId_' + item.ItemID, sql.Int, item.ItemID)
//                     .input('addQty_' + item.ItemID, sql.Decimal(18,2), item.QtyProduced)
//                     .query(`
//                         UPDATE mridul.ProductionItems 
//                         SET QtyCompleted = QtyCompleted + @addQty_${item.ItemID},
//                             ItemStatus = CASE 
//                                 WHEN (QtyCompleted + @addQty_${item.ItemID}) >= QtyRequired THEN 'Completed' 
//                                 ELSE 'Pending' 
//                             END
//                         WHERE ItemID = @itemId_${item.ItemID}
//                     `);
                    
//                 // C. Update the Warehouse/Inventory (Add Finished Goods to ProductMaster)
//                 await request
//                     .input('invProdId_' + item.ItemID, sql.Int, item.ProductID)
//                     .input('invQty_' + item.ItemID, sql.Decimal(18,2), item.QtyProduced)
//                     .query(`
//                         UPDATE mridul.ProductMaster
//                         SET ClosingBalance = ISNULL(ClosingBalance, 0) + @invQty_${item.ItemID}
//                         WHERE ProductID = @invProdId_${item.ItemID}
//                     `);
//             }

//             // D. Check if the entire Master Order is now completed
//             await request
//                 .input('checkOrderId', sql.Int, OrderID)
//                 .query(`
//                     UPDATE mridul.ProductionOrders
//                     SET Status = CASE 
//                         WHEN NOT EXISTS (SELECT 1 FROM mridul.ProductionItems WHERE OrderID = @checkOrderId AND ItemStatus = 'Pending') 
//                         THEN 'Completed' 
//                         ELSE 'Partial' 
//                     END
//                     WHERE OrderID = @checkOrderId
//                 `);

//             await transaction.commit();
//             res.status(201).json({ message: 'Batch Generated', batchNo });
            
//         } catch (txnErr) {
//             await transaction.rollback();
//             throw txnErr;
//         }
//     } catch (err) {
//         console.error("Batch creation failed:", err);
//         res.status(500).json({ error: 'Failed to generate batch' });
//     }
// });

// ==========================================
// PRODUCT MASTER ROUTES
// ==========================================

// Create a new product (CREATE)
app.post('/api/products', async (req, res) => {
    try {
        // Extract the 3 new fields from the frontend request
        const { productName, brandId, materialType, itemState, unitOfMeasure } = req.body;
        
        if (!productName || !brandId) {
            return res.status(400).json({ error: 'Name and Brand are required' });
        }

        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('name', sql.VarChar, productName)
            .input('brandId', sql.Int, brandId)
            .input('materialType', sql.VarChar, materialType || 'Finished Good')
            .input('itemState', sql.VarChar, itemState || 'Solid')
            .input('uom', sql.VarChar, unitOfMeasure || 'Pcs')
            .query(`
                INSERT INTO mridul.ProductMaster 
                (ProductName, BrandID, MaterialType, ItemState, UnitOfMeasure) 
                VALUES (@name, @brandId, @materialType, @itemState, @uom)
            `);
            
        res.status(201).json({ message: 'Product created successfully!' });
    } catch (err) { 
        console.error('Error creating product:', err);
        res.status(500).json({ error: 'Failed to create product' }); 
    }
});

// Fetch all products (READ)
app.get('/api/products', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        // Added the 3 new columns to the SELECT statement
        // Changed to LEFT JOIN to prevent products from disappearing if a brand is deleted
        const result = await pool.request().query(`
            SELECT 
                p.ProductID, 
                p.ProductName, 
                p.ClosingBalance, 
                p.BrandID, 
                b.BrandName,
                p.MaterialType,
                p.ItemState,
                p.UnitOfMeasure
            FROM mridul.ProductMaster p
            LEFT JOIN mridul.BrandMaster b ON p.BrandID = b.BrandID
        `);
        res.status(200).json(result.recordset);
    } catch (err) { 
        console.error('Error fetching products:', err);
        res.status(500).json({ error: 'Failed to fetch products' }); 
    }
});

// Update an existing product (EDIT)
app.post('/api/products/edit/:id', async (req, res) => {
    try {
        const { id } = req.params;
        // Extract the 3 new fields
        const { productName, brandId, materialType, itemState, unitOfMeasure } = req.body;
        
        if (!productName || !brandId) {
            return res.status(400).json({ error: 'Name and Brand are required' });
        }

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .input('name', sql.VarChar, productName)
            .input('brandId', sql.Int, brandId)
            .input('materialType', sql.VarChar, materialType || 'Finished Good')
            .input('itemState', sql.VarChar, itemState || 'Solid')
            .input('uom', sql.VarChar, unitOfMeasure || 'Pcs')
            .query(`
                UPDATE mridul.ProductMaster 
                SET ProductName = @name, 
                    BrandID = @brandId,
                    MaterialType = @materialType,
                    ItemState = @itemState,
                    UnitOfMeasure = @uom
                WHERE ProductID = @id
            `);
        
        if (result.rowsAffected[0] === 0) {
            return res.status(404).json({ error: 'Product not found' });
        }
        
        res.status(200).json({ message: 'Product updated successfully!' });
    } catch (err) { 
        console.error('Error updating product:', err);
        res.status(500).json({ error: 'Failed to update product' }); 
    }
});

// Delete a product (DELETE) - No schema changes needed, but preserved POST Tunneling
app.post('/api/products/delete/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .query('DELETE FROM mridul.ProductMaster WHERE ProductID = @id');
        
        if (result.rowsAffected[0] === 0) {
            return res.status(404).json({ error: 'Product not found' });
        }
        
        res.status(200).json({ message: 'Product deleted successfully!' });
    } catch (err) { 
        console.error('Error deleting product:', err);
        res.status(500).json({ error: 'Failed to delete product. It may be linked to existing production or sales orders.' }); 
    }
});

// ==========================================
// TANK MASTER ROUTES
// ==========================================
app.post('/api/tanks', async (req, res) => {
    try {
        const { tankName, capacity } = req.body;
        if (!tankName || !capacity) return res.status(400).json({ error: 'Name and Capacity required' });

        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('name', sql.VarChar, tankName)
            .input('cap', sql.Int, capacity)
            .query('INSERT INTO mridul.TankMaster (TankName, Capacity) VALUES (@name, @cap)');
        res.status(201).json({ message: 'Tank created successfully!' });
    } catch (err) { res.status(500).json({ error: 'Failed to create tank' }); }
});

// Get all tanks (GET)
app.get('/api/tanks', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        
        // 🔥 FIX: Sanitize NULL values into 0 so React math doesn't break
        // Also pre-calculating FreeSpace at the database level as a failsafe
        const result = await pool.request().query(`
            SELECT 
                TankID,
                TankName,
                ISNULL(Capacity, 0) AS Capacity,
                ISNULL(CurrentStock, 0) AS CurrentStock,
                (ISNULL(Capacity, 0) - ISNULL(CurrentStock, 0)) AS FreeSpace
            FROM mridul.TankMaster
        `);
        
        res.status(200).json(result.recordset);
    } catch (err) { 
        console.error('Error fetching tanks:', err.message);
        res.status(500).json({ error: 'Failed to fetch tanks' }); 
    }
});

// Update an existing tank (EDIT)
app.post('/api/tanks/edit/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { tankName, capacity } = req.body;
        
        if (!tankName || !capacity) return res.status(400).json({ error: 'Tank name and capacity are required' });

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .input('name', sql.VarChar, tankName)
            .input('capacity', sql.Int, capacity)
            .query('UPDATE mridul.TankMaster SET TankName = @name, Capacity = @capacity WHERE TankID = @id');
        
        if (result.rowsAffected[0] === 0) return res.status(404).json({ error: 'Tank not found' });
        res.status(200).json({ message: 'Tank updated successfully!' });
    } catch (err) { 
        res.status(500).json({ error: 'Failed to update tank' }); 
    }
});

// Delete a tank (DELETE)
app.post('/api/tanks/delete/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .query('DELETE FROM mridul.TankMaster WHERE TankID = @id');
        
        if (result.rowsAffected[0] === 0) return res.status(404).json({ error: 'Tank not found' });
        res.status(200).json({ message: 'Tank deleted successfully!' });
    } catch (err) { 
        res.status(500).json({ error: 'Failed to delete tank. Ensure it is not tied to existing inventory records.' }); 
    }
});

// ==========================================
// PARTY MASTER ROUTES
// ==========================================

// 1. GET: Fetch all Parties with Designation details
app.get('/api/parties', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query(`
            SELECT 
                p.PartyID, p.PartyName, p.PartyType, p.ContactNumber, p.Address, p.GSTNumber, p.DesignationID, d.DesignationName 
            FROM mridul.PartyMaster p
            LEFT JOIN mridul.DesignationMaster d ON p.DesignationID = d.DesignationID
            ORDER BY p.PartyType, p.PartyName
        `);
        res.status(200).json(result.recordset); 
    } catch (err) {
        console.error('Error fetching parties:', err);
        res.status(500).json({ error: 'Failed to fetch parties' });
    }
});

// 2. POST: Create a new Party (Employee, Vendor, Customer)
app.post('/api/parties', async (req, res) => {
    try {
        const { partyName, partyType, designationId, phone, address, gstNumber } = req.body;
        
        if (!partyName || !partyType) {
            return res.status(400).json({ error: 'Party Name and Type are required' });
        }

        const pool = await sql.connect(dbConfig);
        await pool.request()
            .input('name', sql.VarChar, partyName)
            .input('type', sql.VarChar, partyType)
            .input('desigId', sql.Int, partyType === 'Employee' && designationId ? designationId : null)
            .input('contact', sql.VarChar, partyType !== 'Employee' ? (phone || '') : '')
            .input('address', sql.VarChar, partyType !== 'Employee' ? (address || '') : '')
            .input('gst', sql.VarChar, partyType !== 'Employee' ? (gstNumber || '') : '')
            .query(`
                INSERT INTO mridul.PartyMaster 
                (PartyName, PartyType, DesignationID, ContactNumber, Address, GSTNumber)
                VALUES (@name, @type, @desigId, @contact, @address, @gst)
            `);
            
        res.status(201).json({ message: 'Party created successfully!' });
    } catch (err) {
        console.error('Error creating party:', err);
        res.status(500).json({ error: 'Failed to create party.' });
    }
});

// 3. POST: Update an existing Party (EDIT via POST Tunneling)
app.post('/api/parties/edit/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { partyName, partyType, designationId, phone, address, gstNumber } = req.body;
        
        if (!partyName || !partyType) {
            return res.status(400).json({ error: 'Party Name and Type are required' });
        }

        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .input('name', sql.VarChar, partyName)
            .input('type', sql.VarChar, partyType)
            .input('desigId', sql.Int, partyType === 'Employee' && designationId ? designationId : null)
            .input('contact', sql.VarChar, partyType !== 'Employee' ? (phone || '') : '')
            .input('address', sql.VarChar, partyType !== 'Employee' ? (address || '') : '')
            .input('gst', sql.VarChar, partyType !== 'Employee' ? (gstNumber || '') : '')
            .query(`
                UPDATE mridul.PartyMaster 
                SET PartyName = @name, 
                    PartyType = @type, 
                    DesignationID = @desigId, 
                    ContactNumber = @contact, 
                    Address = @address, 
                    GSTNumber = @gst
                WHERE PartyID = @id
            `);
        
        if (result.rowsAffected[0] === 0) {
            return res.status(404).json({ error: 'Party not found' });
        }
        
        res.status(200).json({ message: 'Party updated successfully!' });
    } catch (err) { 
        console.error('Error updating party:', err);
        res.status(500).json({ error: 'Failed to update party' }); 
    }
});

// 4. POST: Remove a Party (DELETE via POST Tunneling)
app.post('/api/parties/delete/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const pool = await sql.connect(dbConfig);
        const result = await pool.request()
            .input('id', sql.Int, id)
            .query('DELETE FROM mridul.PartyMaster WHERE PartyID = @id');
        
        if (result.rowsAffected[0] === 0) {
            return res.status(404).json({ error: 'Party not found' });
        }
        
        res.status(200).json({ message: 'Party deleted successfully!' });
    } catch (err) { 
        console.error('Error deleting party:', err);
        res.status(500).json({ error: 'Failed to delete party. They are likely tied to existing orders or ledger entries.' }); 
    }
});
// ==========================================
// PURCHASE ORDER ROUTES
// ==========================================

// 1. POST: Create a Purchase Order (Point 9: Auto-Logging User)
app.post('/api/purchase-orders', async (req, res) => {
    const { vendorId, items } = req.body; 
    
    // Extract secure username from JWT middleware, fallback to SystemAdmin if missing
    const loggedInUser = req.user ? req.user.username : 'SystemAdmin';
    
    if (!vendorId || !items || items.length === 0) {
        return res.status(400).json({ error: 'Vendor and at least one item are required' });
    }

    const pool = await sql.connect(dbConfig);
    const transaction = new sql.Transaction(pool);

    try {
        await transaction.begin(); 

        const poNumber = `PO-${Date.now()}`;

        const headerReq = new sql.Request(transaction);
        const headerResult = await headerReq
            .input('poNumber', sql.VarChar, poNumber)
            .input('vendorId', sql.Int, vendorId)
            .input('receivedBy', sql.VarChar, loggedInUser) // 🚨 AUTO-LOGGED IDENTITY
            .query(`
                INSERT INTO mridul.PurchaseOrderHeader (PONumber, VendorID, Status, ReceivedBy) 
                OUTPUT INSERTED.PO_ID 
                VALUES (@poNumber, @vendorId, 'Pending', @receivedBy)
            `);
        
        const newPoId = headerResult.recordset[0].PO_ID; 

        for (const item of items) {
            // Safety check against negative quantities injected via API
            const safeQty = Math.max(1, parseInt(item.quantity) || 1);
            
            const detailReq = new sql.Request(transaction);
            await detailReq
                .input('poId', sql.Int, newPoId)
                .input('productId', sql.Int, item.productId)
                .input('qty', sql.Int, safeQty)
                .input('rate', sql.Decimal(10, 2), item.rate || 0)
                .query(`
                    INSERT INTO mridul.PurchaseOrderDetails (PO_ID, ProductID, Quantity, Rate) 
                    VALUES (@poId, @productId, @qty, @rate)
                `);
        }

        await transaction.commit(); 
        res.status(201).json({ message: 'Purchase Order created successfully!', poNumber });

    } catch (err) {
        try { await transaction.rollback(); } catch (rollbackErr) { console.error(rollbackErr); }
        console.error('PO Transaction Failed:', err);
        res.status(500).json({ error: 'Failed to generate Purchase Order' });
    }
});

// 2. GET: Fetch Purchase Orders (Headers only for the list view)
app.get('/api/purchase-orders', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query(`
            SELECT 
                po.PO_ID, po.PONumber, po.OrderDate, po.Status,
                v.PartyName AS VendorName
            FROM mridul.PurchaseOrderHeader po
            INNER JOIN mridul.PartyMaster v ON po.VendorID = v.PartyID
            ORDER BY po.OrderDate DESC
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('Error fetching POs:', err);
        res.status(500).json({ error: 'Failed to fetch Purchase Orders' });
    }
});

// 2b. GET: Fetch specific line items for a Purchase Order (used for PDF Generation)
app.get('/api/purchase-orders/:id/items', async (req, res) => {
    try {
        const { id } = req.params;
        const pool = await sql.connect(dbConfig);
        
        const result = await pool.request()
            .input('poId', sql.Int, id)
            .query(`
                SELECT 
                    i.Quantity, 
                    i.Rate, 
                    p.ProductName 
                FROM mridul.PurchaseOrderDetails i
                INNER JOIN mridul.ProductMaster p ON i.ProductID = p.ProductID
                WHERE i.PO_ID = @poId
            `);
            
        res.status(200).json(result.recordset);
    } catch (err) { 
        console.error('Error fetching PO items:', err);
        res.status(500).json({ error: 'Failed to fetch purchase order items' }); 
    }
});

// 3. DELETE: Cancel a pending PO (Enterprise Best Practice)
app.post('/api/purchase-orders/delete/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const pool = await sql.connect(dbConfig);
        
        // Only allow deletion if the PO hasn't been received yet
        const result = await pool.request()
            .input('poId', sql.Int, id)
            .query(`
                DELETE FROM mridul.PurchaseOrderHeader 
                WHERE PO_ID = @poId AND Status = 'Pending'
            `);
        
        if (result.rowsAffected[0] === 0) {
            return res.status(400).json({ error: 'Cannot delete order. It is already received or does not exist.' });
        }

        res.status(200).json({ message: 'Purchase Order cancelled successfully.' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to cancel Purchase Order' });
    }
});

// ==========================================
// PURCHASE RECEIVING & INVENTORY ROUTES
// ==========================================

// 1. POST: Process Received Goods (GRN), Update Inventory & Tank Stock
app.post('/api/purchase-receivings', async (req, res) => {
    const receivedBy = req.user ? req.user.username : 'System';
    const { vendorId, invoiceNo, vehicleNo, items } = req.body;

    if (!vendorId || !items || items.length === 0) {
        return res.status(400).json({ error: 'Vendor and at least one received item are required.' });
    }

    const pool = await sql.connect(dbConfig);
    const transaction = new sql.Transaction(pool);

    try {
        await transaction.begin(); 
        const grnNumber = `GRN-${Date.now()}`;

        for (const item of items) {
            const { productId, quantity, requiresTank, tankId } = item;

            const safeVendorId = parseInt(vendorId, 10);
            const safeProductId = parseInt(productId, 10);
            
            // Note: Your DB expects an INT for ReceivedQty based on your schema check
            const safeQty = parseInt(quantity, 10); 
            const safeTankId = (requiresTank && tankId) ? parseInt(tankId, 10) : null;

            // Step 1: Log the Receiving Entry (Aligned with actual DB columns)
            await new sql.Request(transaction)
                .input('grn', sql.VarChar, grnNumber)
                .input('vendorId', sql.Int, safeVendorId)
                .input('productId', sql.Int, safeProductId)
                .input('tankId', sql.Int, safeTankId)
                .input('qty', sql.Int, safeQty) 
                .input('invoiceNo', sql.VarChar, invoiceNo || '')
                .input('vehicleNo', sql.VarChar, vehicleNo || '')
                .input('receivedBy', sql.VarChar, receivedBy)
                .query(`
                    INSERT INTO mridul.PurchaseReceiving 
                    (GRN_Number, VendorID, ProductID, TankID, ReceivedQty, InvoiceNo, VehicleNo, ReceiptDate, ReceivedBy)
                    VALUES 
                    (@grn, @vendorId, @productId, @tankId, @qty, @invoiceNo, @vehicleNo, GETDATE(), @receivedBy)
                `);

            // Step 2: Update Main Warehouse Inventory
            await new sql.Request(transaction)
                .input('productId', sql.Int, safeProductId)
                .input('qty', sql.Int, safeQty)
                .query(`
                    UPDATE mridul.ProductMaster 
                    SET ClosingBalance = ISNULL(ClosingBalance, 0) + @qty 
                    WHERE ProductID = @productId
                `);

            // Step 3: Tank Overfill Protection
            if (requiresTank && safeTankId) {
                const tankResult = await new sql.Request(transaction)
                    .input('tankId', sql.Int, safeTankId)
                    .input('qty', sql.Int, safeQty)
                    .query(`
                        UPDATE mridul.TankMaster 
                        SET CurrentStock = ISNULL(CurrentStock, 0) + @qty 
                        OUTPUT INSERTED.CurrentStock, INSERTED.Capacity, INSERTED.TankName
                        WHERE TankID = @tankId
                    `);

                if (tankResult.recordset.length > 0) {
                    const { CurrentStock, Capacity, TankName } = tankResult.recordset[0];
                    if (CurrentStock > Capacity) {
                        throw new Error(`OVERFILL:${TankName}:${Capacity}`);
                    }
                }
            }
        }

        await transaction.commit(); 
        res.status(201).json({ message: 'Goods received successfully!' });

    } catch (err) {
        if (transaction) {
            try { await transaction.rollback(); } catch (e) { }
        }
        
        console.error('Receiving Transaction Failed:', err.message);

        if (err.message && err.message.startsWith('OVERFILL')) {
            const [_, tankName, capacity] = err.message.split(':');
            return res.status(400).json({ error: `Cannot receive items. This will overfill ${tankName} (Max Capacity: ${capacity}L).` });
        }
        res.status(500).json({ error: 'Failed to process receiving. Check terminal for SQL errors.' });
    }
});

// 2. GET: Fetch Recent Receivings
app.get('/api/purchase-receivings', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query(`
            SELECT TOP 50 
                pr.ReceiptID, 
                pr.GRN_Number, 
                pr.InvoiceNo, 
                pr.ReceiptDate AS ReceiveDate, 
                p.PartyName AS VendorName 
            FROM mridul.PurchaseReceiving pr
            LEFT JOIN mridul.PartyMaster p ON pr.VendorID = p.PartyID
            ORDER BY pr.ReceiptDate DESC
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('Error fetching receivings:', err.message);
        res.status(500).json({ error: 'Failed to fetch receivings' });
    }
});

// ==========================================
// UNIFIED PRODUCTION & FINISHED GOODS ROUTES (SERVER2.JS)
// ==========================================

// 1. GET: Fetch all Production Orders
app.get('/api/production-orders', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query(`
            SELECT 
                po.ProductionOrderID, 
                'PRD-' + CAST(po.ProductionOrderID AS VARCHAR) AS OrderNo,
                ISNULL(po.OrderDate, GETDATE()) AS OrderDate, 
                ISNULL(po.Status, 'Pending') AS Status,
                ISNULL(po.TargetQuantity, 0) AS TargetQuantity,
                po.ProductID,
                ISNULL(p.ProductName, 'Unknown Product') AS ProductName
            FROM mridul.ProductionOrder po
            LEFT JOIN mridul.ProductMaster p ON po.ProductID = p.ProductID
            ORDER BY po.ProductionOrderID DESC
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('SQL Error in GET /api/production-orders:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 2. POST: Create New Production Order
app.post('/api/production-orders', async (req, res) => {
    try {
        const { productId, targetQuantity, salesOrderRef } = req.body;
        if (!productId || !targetQuantity) {
            return res.status(400).json({ error: 'Product and Target Quantity are required' });
        }

        const pool = await sql.connect(dbConfig);
        
        try {
            await pool.request().query(`
                IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[mridul].[ProductionOrder]'))
                BEGIN
                    CREATE TABLE mridul.ProductionOrder (
                        ProductionOrderID INT IDENTITY(1,1) PRIMARY KEY,
                        ProductID INT NOT NULL,
                        TargetQuantity FLOAT NOT NULL,
                        SalesOrderRef VARCHAR(50),
                        Status VARCHAR(20) DEFAULT 'Pending',
                        OrderDate DATETIME DEFAULT GETDATE()
                    )
                END
            `);
        } catch (tableErr) {
            console.error('ProductionOrder Table Creation Warning:', tableErr.message);
        }

        await pool.request()
            .input('productId', sql.Int, productId)
            .input('targetQty', sql.Float, targetQuantity)
            .input('salesRef', sql.VarChar, salesOrderRef || '')
            .query(`
                INSERT INTO mridul.ProductionOrder (ProductID, TargetQuantity, SalesOrderRef, Status, OrderDate)
                VALUES (@productId, @targetQty, @salesRef, 'Pending', GETDATE())
            `);

        res.status(201).json({ message: 'Production Order generated successfully!' });
    } catch (err) {
        console.error('SQL Error in POST /api/production-orders:', err.message);
        res.status(500).json({ error: `Database Error: ${err.message}` });
    }
});

// 3. GET: Bulletproof Order Details Fetch for ANY Order ID
app.get(['/api/production/order/:id', '/api/production-orders/:id'], async (req, res) => {
    try {
        const rawId = req.params.id;
        const orderId = parseInt(rawId.toString().replace(/\D/g, ''), 10);
        
        if (isNaN(orderId)) {
            return res.status(400).json({ error: "Invalid Order ID format." });
        }

        const pool = await sql.connect(dbConfig);

        let orderResult = await pool.request()
            .input('orderId', sql.Int, orderId)
            .query(`
                SELECT 
                    po.ProductionOrderID AS OrderID,
                    'PRD-' + CAST(po.ProductionOrderID AS VARCHAR) AS OrderNo,
                    ISNULL(po.Status, 'Pending') AS Status,
                    ISNULL(po.TargetQuantity, 0) AS TargetQuantity,
                    po.ProductID,
                    ISNULL(p.ProductName, 'Unknown Product') AS ProductName,
                    ISNULL(po.TargetQuantity, 0) AS QtyRequired
                FROM mridul.ProductionOrder po
                LEFT JOIN mridul.ProductMaster p ON po.ProductID = p.ProductID
                WHERE po.ProductionOrderID = @orderId
            `);

        if (orderResult.recordset.length === 0) {
            return res.status(404).json({ error: "Order not found or completed." });
        }

        const orderData = orderResult.recordset[0];

        let qtyCompleted = 0;
        try {
            const batchResult = await pool.request()
                .input('orderId', sql.Int, orderData.OrderID)
                .query(`SELECT ISNULL(SUM(QtyProduced), 0) AS TotalCompleted FROM mridul.ProductionBatch WHERE OrderID = @orderId`);
            qtyCompleted = batchResult.recordset[0].TotalCompleted;
        } catch (batchErr) {
            qtyCompleted = 0;
        }

        res.status(200).json({
            order: { 
                OrderID: orderData.OrderID, 
                OrderNo: orderData.OrderNo, 
                Status: orderData.Status 
            },
            items: [{
                ItemID: orderData.OrderID, 
                ProductID: orderData.ProductID,
                ProductName: orderData.ProductName,
                QtyRequired: orderData.QtyRequired,
                QtyCompleted: qtyCompleted
            }]
        });
    } catch (err) {
        console.error('API Error in /api/production/order/:id:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 4. GET: Fetch Recent Batches (Fixed Table & Column mapping)
app.get('/api/production/batches', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        
        await pool.request().query(`
            IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[mridul].[ProductionBatch]'))
            BEGIN
                CREATE TABLE mridul.ProductionBatch (
                    BatchID INT IDENTITY(1,1) PRIMARY KEY,
                    BatchNo VARCHAR(50),
                    OrderID INT,
                    ProductID INT,
                    QtyProduced FLOAT,
                    ProductionDate DATETIME DEFAULT GETDATE()
                )
            END
        `);

        const result = await pool.request().query(`
            SELECT TOP 50 
                ISNULL(pb.BatchNo, 'BTH-GEN') AS BatchNo, 
                ISNULL(pb.ProductionDate, GETDATE()) AS ProductionDate, 
                'PRD-' + CAST(ISNULL(pb.OrderID, 0) AS VARCHAR) AS OrderNo,
                ISNULL(pb.QtyProduced, 0) AS QtyProduced
            FROM mridul.ProductionBatch pb
            ORDER BY pb.ProductionDate DESC, pb.BatchID DESC
        `);
        
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('SQL Error in GET /api/production/batches:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// ROBUST BATCH CREATION ROUTE (SERVER2.JS)
// ==========================================
app.post('/api/production/batch/create', async (req, res) => {
    try {
        const { OrderID, items } = req.body;
        
        if (!OrderID) {
            return res.status(400).json({ error: "Missing OrderID." });
        }
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: "No items provided for batch." });
        }

        const pool = await sql.connect(dbConfig);
        const batchNo = `BTH-${Date.now()}`;

        // Direct insert for each item without complex transaction wrapping if it causes locks
        for (const item of items) {
            await pool.request()
                .input('batchNo', sql.VarChar, batchNo)
                .input('orderId', sql.Int, OrderID)
                .input('productId', sql.Int, item.ProductID)
                .input('qty', sql.Float, item.QtyProduced)
                .query(`
                    INSERT INTO mridul.ProductionBatch (BatchNo, OrderID, ProductID, QtyProduced, ProductionDate)
                    VALUES (@batchNo, @orderId, @productId, @qty, GETDATE())
                `);
        }

        return res.status(201).json({ message: "Batch Generated Successfully", batchNo });
    } catch (err) {
        console.error('CRITICAL ERROR IN /api/production/batch/create:', err);
        return res.status(500).json({ error: err.message || "Internal Server Error during batch creation" });
    }
});

// 6. GET: Fetch Recent Finished Goods
app.get('/api/finished-goods', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        
        try {
            await pool.request().query(`
                IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[mridul].[FinishedGoodsReceipt]'))
                BEGIN
                    CREATE TABLE mridul.FinishedGoodsReceipt (
                        ReceiptID INT IDENTITY(1,1) PRIMARY KEY,
                        ReceiptNo VARCHAR(50),
                        ProductionOrderID INT,
                        ProductID INT,
                        ProducedQuantity FLOAT,
                        WastageQuantity FLOAT,
                        LoggedBy VARCHAR(100),
                        ReceiptDate DATETIME DEFAULT GETDATE()
                    )
                END
            `);
        } catch (tableErr) {
            console.error('FinishedGoodsReceipt Table Creation Warning:', tableErr.message);
        }

        const result = await pool.request().query(`
            SELECT TOP 50 
                fg.ReceiptNo, 
                fg.ReceiptDate, 
                'PRD-' + CAST(fg.ProductionOrderID AS VARCHAR) AS OrderNo,
                ISNULL(p.ProductName, 'Unknown Product') AS ProductName,
                fg.ProducedQuantity,
                fg.WastageQuantity,
                fg.LoggedBy
            FROM mridul.FinishedGoodsReceipt fg
            LEFT JOIN mridul.ProductMaster p ON fg.ProductID = p.ProductID
            ORDER BY fg.ReceiptDate DESC
        `);
        
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('SQL Error in GET /api/finished-goods:', err.message);
        res.status(500).json({ error: 'Database error while fetching finished goods.', details: err.message });
    }
});


// ==========================================
// STRICT FINISHED GOODS RECEIPT (FGR) ROUTE
// ==========================================
app.post(['/api/finished-goods', '/api/fgr'], async (req, res) => {
    let transaction;
    try {
        const poId = parseInt(req.body.poId, 10);
        const targetQty = parseInt(req.body.targetQty, 10);
        const rawNumberString = String(req.body.batchId).replace(/[^0-9]/g, ''); 
        const productId = parseInt(req.body.productId, 10);
        const yieldQty = parseInt(req.body.yieldQty || 0, 10); 
        const wasteQty = parseInt(req.body.wasteQty || 0, 10); 
        const receivedBy = (req.user && req.user.username) || req.body.receivedBy || 'System';
        const totalProcessingQty = yieldQty + wasteQty;
        if (!poId || !rawNumberString || !productId || totalProcessingQty <= 0) {
            return res.status(400).json({ error: "Invalid data. Must include PO, Batch, Product, and a valid quantity." });
        }
        const pool = await sql.connect(dbConfig);
        transaction = new sql.Transaction(pool);
        await transaction.begin();
        // RULE 1: STRICT VALIDATION - WILDCARD SEARCH
        // -------------------------------------------
        const checkResult = await new sql.Request(transaction)
            .input('rawIdString', sql.VarChar, rawNumberString) 
            .query(`
                SELECT 
                    b.BatchID, 
                    b.QtyProduced AS BatchedQty, 
                    ISNULL((SELECT SUM(ProducedQuantity + WastageQuantity) FROM mridul.FinishedGoodsReceipt WHERE BatchID = b.BatchID), 0) AS AlreadyCompletedQty
                FROM mridul.ProductionBatch b 
                WHERE b.BatchNo LIKE '%' + @rawIdString + '%' 
                   OR CAST(b.BatchID AS VARCHAR) = @rawIdString
            `);

        if (checkResult.recordset.length === 0) {
            throw new Error(`Batch number ${rawNumberString} not found in the database. Check if it exists in ProductionBatch.`);
        }

        const internalBatchId = checkResult.recordset[0].BatchID;
        const batchedQty = checkResult.recordset[0].BatchedQty;
        const alreadyCompleted = checkResult.recordset[0].AlreadyCompletedQty;
        const remainingInBatch = batchedQty - alreadyCompleted;

        if (totalProcessingQty > remainingInBatch) {
            throw new Error(`Strict Validation Failed: You are trying to receive ${totalProcessingQty} items, but only ${remainingInBatch} items are left in this batch.`);
        }

        // ---------------------------------------------------------
        // RULE 2: INSERT FGR RECORD
        // ---------------------------------------------------------
        await new sql.Request(transaction)
            .input('poId', sql.Int, poId)
            .input('batchId', sql.BigInt, internalBatchId) 
            .input('productId', sql.Int, productId)
            .input('yieldQty', sql.Int, yieldQty)
            .input('wasteQty', sql.Int, wasteQty)
            .input('receivedBy', sql.VarChar, receivedBy)
            .query(`
                INSERT INTO mridul.FinishedGoodsReceipt 
                (ProductionOrderID, BatchID, ProductID, ProducedQuantity, WastageQuantity, LoggedBy, ReceiptDate)
                VALUES (@poId, @batchId, @productId, @yieldQty, @wasteQty, @receivedBy, GETDATE())
            `);

        // ---------------------------------------------------------
        // RULE 3: UPDATE MAIN STOCK
        // ---------------------------------------------------------
        if (yieldQty > 0) {
            await new sql.Request(transaction)
                .input('productId', sql.Int, productId)
                .input('yieldQty', sql.Int, yieldQty)
                .query(`
                    UPDATE mridul.ProductMaster 
                    SET ClosingBalance = ISNULL(ClosingBalance, 0) + @yieldQty 
                    WHERE ProductID = @productId
                `);
        }



// ---------------------------------------------------------
        // RULE 4: AUTO-UPDATE PRODUCTION ORDER STATUS
        // Using exactly 'ProductionOrderID' and 'TargetQuantity' from the real table
        // ---------------------------------------------------------
        await new sql.Request(transaction)
            .input('poId', sql.Int, poId)
            .query(`
                DECLARE @TargetQty INT;
                DECLARE @TotalCompleted INT;

                -- Asli table (ProductionOrder) se TargetQuantity nikal rahe hain
                SELECT @TargetQty = TargetQuantity 
                FROM mridul.ProductionOrder 
                WHERE ProductionOrderID = @poId;

                -- Receipts table se total completed calculate kar rahe hain
                SELECT @TotalCompleted = ISNULL(SUM(ProducedQuantity + WastageQuantity), 0) 
                FROM mridul.FinishedGoodsReceipt 
                WHERE ProductionOrderID = @poId;

                -- Status update kar rahe hain exact ProductionOrderID use karke
                IF @TotalCompleted >= @TargetQty
                    UPDATE mridul.ProductionOrder SET Status = 'Completed' WHERE ProductionOrderID = @poId;
                ELSE IF @TotalCompleted > 0
                    UPDATE mridul.ProductionOrder SET Status = 'Pending' WHERE ProductionOrderID = @poId;
                ELSE
                    UPDATE mridul.ProductionOrder SET Status = 'Raised' WHERE ProductionOrderID = @poId;
            `);
        await transaction.commit();
        return res.status(201).json({ message: 'Finished Goods received safely, Stock updated, and PO Status checked!' });
    } catch (err) {
        console.error('FGR CRASH:', err.message);
        if (transaction) {
            try { await transaction.rollback(); } catch (rollbackErr) { }
        }
        return res.status(400).json({ error: err.message });
    }
});
// ==========================================
// PHYSICAL STOCK ISSUANCE ROUTES
// ==========================================

// 1. POST: Issue Materials to a Department
app.post('/api/stock-issuances', async (req, res) => {
    const issuedBy = req.user ? req.user.username : 'System';
    // We now capture 'department' exactly as the React payload sends it
    const { department, items } = req.body; 

    if (!department || !items || items.length === 0) {
        return res.status(400).json({ error: 'Department and at least one item are required' });
    }

    const pool = await sql.connect(dbConfig);
    const transaction = new sql.Transaction(pool);

    try {
        await transaction.begin(); 

        const issueNumber = `ISS-${Date.now()}`;

        // Step 1: Insert into Issual Header with the new Department column
        const headerResult = await new sql.Request(transaction)
            .input('issueNum', sql.VarChar, issueNumber)
            .input('department', sql.VarChar, department)
            .input('issuedBy', sql.VarChar, issuedBy)
            .query(`
                INSERT INTO mridul.IssualHeader (IssueNumber, Department, IssueDate, IssuedBy)
                OUTPUT INSERTED.IssueID
                VALUES (@issueNum, @department, GETDATE(), @issuedBy)
            `);
        
        const newIssueId = headerResult.recordset[0].IssueID;

        // Step 2: Loop through items to insert Details AND deduct Inventory securely
        for (const item of items) {
            const safeProductId = parseInt(item.productId, 10);
            const safeQty = parseInt(item.quantity, 10);

            // Insert into Details (Notice TankID is omitted/NULL for general issuances)
            await new sql.Request(transaction)
                .input('issueId', sql.Int, newIssueId)
                .input('productId', sql.Int, safeProductId)
                .input('qty', sql.Int, safeQty)
                .query(`
                    INSERT INTO mridul.IssualDetails (IssueID, ProductID, Quantity)
                    VALUES (@issueId, @productId, @qty)
                `);
            
            // Deduct the issued quantity from Main ProductMaster
            const stockResult = await new sql.Request(transaction)
                .input('productId', sql.Int, safeProductId)
                .input('qty', sql.Int, safeQty)
                .query(`
                    UPDATE mridul.ProductMaster
                    SET ClosingBalance = ISNULL(ClosingBalance, 0) - @qty
                    OUTPUT INSERTED.ClosingBalance, INSERTED.ProductName
                    WHERE ProductID = @productId
                `);
            
            // Safety Check: Prevent Negative Stock
            if (stockResult.recordset.length > 0 && stockResult.recordset[0].ClosingBalance < 0) {
                const productName = stockResult.recordset[0].ProductName;
                throw new Error(`INSUFFICIENT_STOCK:${productName}`);
            }
        }

        await transaction.commit(); 
        res.status(201).json({ message: 'Materials successfully issued to the floor!' });

    } catch (err) {
        if (transaction) {
            try { await transaction.rollback(); } catch (e) {}
        }
        
        console.error('Issual Transaction Failed:', err.message);
        
        if (err.message && err.message.startsWith('INSUFFICIENT_STOCK')) {
            const productName = err.message.split(':')[1];
            return res.status(400).json({ error: `Insufficient stock of ${productName}. Cannot issue.` });
        }
        
        res.status(500).json({ error: 'Failed to issue materials. Server encountered an error.' });
    }
});

// 2. GET: Fetch Issual History
app.get('/api/stock-issuances', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        
        // Aliasing the SQL output to perfectly match what React expects (IssualNo, IssualDate)
        const result = await pool.request().query(`
            SELECT 
                h.IssueID, 
                h.IssueNumber AS IssualNo, 
                h.Department, 
                h.IssueDate AS IssualDate, 
                (SELECT COUNT(*) FROM mridul.IssualDetails d WHERE d.IssueID = h.IssueID) AS TotalItems
            FROM mridul.IssualHeader h
            ORDER BY h.IssueDate DESC
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('Error fetching issuances:', err);
        res.status(500).json({ error: 'Failed to fetch Issual records' });
    }
});


// SALES ORDER ROUTES
// ==========================================

// 1. POST: Create a Sales Order (Header + Details Transaction)
app.post('/api/sales-orders', async (req, res) => {
    const { customerId, items } = req.body; 
    
    if (!customerId || !items || items.length === 0) {
        return res.status(400).json({ error: 'Customer and at least one item are required' });
    }

    const pool = await sql.connect(dbConfig);
    const transaction = new sql.Transaction(pool);

    try {
        await transaction.begin();

        // Generate unique Sales Order Number
        const soNumber = `SO-${Date.now()}`;

        // Insert Header
        const headerReq = new sql.Request(transaction);
        const headerResult = await headerReq
            .input('soNumber', sql.VarChar, soNumber)
            .input('customerId', sql.Int, customerId)
            .query(`
                INSERT INTO mridul.SalesOrderHeader (SONumber, CustomerID) 
                OUTPUT INSERTED.SO_ID 
                VALUES (@soNumber, @customerId)
            `);
        
        const newSoId = headerResult.recordset[0].SO_ID; 

        // Insert Details
        for (const item of items) {
            const detailReq = new sql.Request(transaction);
            await detailReq
                .input('soId', sql.Int, newSoId)
                .input('productId', sql.Int, item.productId)
                .input('qty', sql.Int, item.quantity)
                .input('rate', sql.Decimal(10, 2), item.rate)
                .query(`
                    INSERT INTO mridul.SalesOrderDetails (SO_ID, ProductID, Quantity, Rate) 
                    VALUES (@soId, @productId, @qty, @rate)
                `);
        }

        await transaction.commit();
        res.status(201).json({ message: 'Sales Order generated successfully!', soNumber });

    } catch (err) {
        // Safe Rollback Implementation
        try {
            await transaction.rollback();
        } catch (rollbackErr) {
            console.error('Rollback failed:', rollbackErr);
        }
        console.error('Sales Order Transaction Failed:', err);
        res.status(500).json({ error: 'Failed to generate Sales Order' });
    }
});

// 2. GET: Fetch Sales Orders
app.get('/api/sales-orders', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const result = await pool.request().query(`
            SELECT 
                so.SO_ID, so.SONumber, so.OrderDate, so.Status,
                c.PartyName AS CustomerName
            FROM mridul.SalesOrderHeader so
            INNER JOIN mridul.PartyMaster c ON so.CustomerID = c.PartyID
            ORDER BY so.OrderDate DESC
        `);
        res.status(200).json(result.recordset);
    } catch (err) {
        console.error('Error fetching Sales Orders:', err);
        res.status(500).json({ error: 'Failed to fetch Sales Orders' });
    }
});

// 3. GET: Fetch specific line items for a Sales Order (used for PDF Generation)
app.get('/api/sales-orders/:id/items', async (req, res) => {
    try {
        const { id } = req.params;
        const pool = await sql.connect(dbConfig);
        
        // FIXED: Querying mridul.SalesOrderDetails to match the POST route
        const result = await pool.request()
            .input('soId', sql.Int, id)
            .query(`
                SELECT 
                    i.Quantity, 
                    i.Rate, 
                    p.ProductName 
                FROM mridul.SalesOrderDetails i
                INNER JOIN mridul.ProductMaster p ON i.ProductID = p.ProductID
                WHERE i.SO_ID = @soId
            `);
            
        res.status(200).json(result.recordset);
    } catch (err) { 
        res.status(500).json({ error: 'Failed to fetch sales order items' }); 
    }
});

// ==========================================
// SALES DISPATCH & OUTBOUND ROUTES (COMPLETE & FINAL)
// ==========================================

// ==========================================
// 1. GET: Fetch Sales Order Items (V2 - Corrected Table Name)
// ==========================================
app.get('/api/sales-orders/:id/dispatch-items-v2', async (req, res) => {
    try {
        const soId = parseInt(req.params.id, 10);
        if (isNaN(soId)) return res.status(400).json({ error: "Invalid Sales Order ID" });

        const pool = await sql.connect(dbConfig);
        
        // Fixed table name to mridul.SalesOrderDetails
        const result = await pool.request()
            .input('soId', sql.Int, soId)
            .query(`
                SELECT 
                    d.ProductID, 
                    ISNULL(p.ProductName, 'Unknown Product') AS ProductName,
                    ISNULL(d.Quantity, 0) AS Quantity,
                    ISNULL(d.Rate, 0) AS Rate
                FROM mridul.SalesOrderDetails d
                LEFT JOIN mridul.ProductMaster p ON d.ProductID = p.ProductID
                WHERE d.SO_ID = @soId
            `);

        return res.status(200).json(result.recordset || []);
    } catch (err) {
        console.error('🔥 SQL CRASH IN V2 ROUTE:', err.message);
        return res.status(500).json({ error: `Database Crash: ${err.message}` });
    }
});

// 2. GET: Fetch Dispatch History (Handles Plural/Singular & Prevents HTML Crash)
app.get(['/api/sales-dispatch', '/api/sales-dispatches'], async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        
        await pool.request().query(`
            IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[mridul].[SalesDispatch]'))
            BEGIN
                CREATE TABLE mridul.SalesDispatch (
                    DispatchID INT IDENTITY(1,1) PRIMARY KEY,
                    SO_ID INT NOT NULL,
                    ProductID INT NOT NULL,
                    DispatchedQty INT NOT NULL,
                    VehicleNumber VARCHAR(50),
                    DispatchedBy VARCHAR(100),
                    DispatchDate DATETIME DEFAULT GETDATE()
                )
            END
        `);

        const result = await pool.request().query(`
            SELECT TOP 50 
                d.DispatchID, d.DispatchDate, d.DispatchedQty, d.VehicleNumber, d.DispatchedBy,
                so.SONumber, 
                ISNULL(p.ProductName, 'Unknown Product') AS ProductName,
                ISNULL(c.PartyName, 'Customer') AS CustomerName,
                ISNULL(c.Address, '') AS CustomerAddress,
                ISNULL(c.ContactNumber, '') AS CustomerPhone
            FROM mridul.SalesDispatch d
            INNER JOIN mridul.SalesOrderHeader so ON d.SO_ID = so.SO_ID
            INNER JOIN mridul.ProductMaster p ON d.ProductID = p.ProductID
            LEFT JOIN mridul.PartyMaster c ON so.CustomerID = c.PartyID
            ORDER BY d.DispatchDate DESC
        `);
        
        return res.status(200).json(result.recordset);
    } catch (err) {
        console.error('Error fetching dispatches:', err.message);
        return res.status(500).json({ error: 'Failed to fetch dispatch records' });
    }
});

// 3. POST: Bulletproof Dispatch Creator (Validates Data & Deducts Inventory safely)
app.post(['/api/sales-dispatch', '/api/sales-dispatches'], async (req, res) => {
    let transaction; 

    try {
        const soId = parseInt(req.body.soId || req.body.SO_ID || req.body.salesOrderId, 10);
        const vehicleNumber = req.body.vehicleNumber || req.body.vehicleNo || req.body.vehicle || 'N/A';
        const dispatchedBy = (req.user && req.user.username) || req.body.dispatchedBy || 'System';
        const rawItems = req.body.items || req.body.dispatchItems;

        if (!soId || isNaN(soId)) {
            return res.status(400).json({ error: "Valid Sales Order ID is required." });
        }
        if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
            return res.status(400).json({ error: 'Dispatch items array is missing or empty.' });
        }

        const pool = await sql.connect(dbConfig);
        
        transaction = new sql.Transaction(pool);
        await transaction.begin();

        for (const rawItem of rawItems) {
            const productId = parseInt(rawItem.productId || rawItem.ProductID || rawItem.itemId, 10);
            const quantity = parseInt(rawItem.quantity || rawItem.qty || rawItem.DispatchedQty, 10);

            if (!productId || isNaN(productId) || !quantity || isNaN(quantity)) {
                await transaction.rollback();
                return res.status(400).json({ 
                    error: `Invalid Item Data. ProductID or Quantity is missing/invalid. Received ProductID: ${rawItem.productId}, Qty: ${rawItem.quantity}` 
                });
            }

            // A. Insert Dispatch Record
            await new sql.Request(transaction)
                .input('soId', sql.Int, soId)
                .input('productId', sql.Int, productId)
                .input('qty', sql.Int, quantity)
                .input('vehicle', sql.VarChar, vehicleNumber)
                .input('dispatchedBy', sql.VarChar, dispatchedBy)
                .query(`
                    INSERT INTO mridul.SalesDispatch (SO_ID, ProductID, DispatchedQty, VehicleNumber, DispatchedBy)
                    VALUES (@soId, @productId, @qty, @vehicle, @dispatchedBy)
                `);

            // B. Deduct Stock safely
            const stockResult = await new sql.Request(transaction)
                .input('productId', sql.Int, productId)
                .input('qty', sql.Int, quantity)
                .query(`
                    UPDATE mridul.ProductMaster 
                    SET ClosingBalance = ISNULL(ClosingBalance, 0) - @qty 
                    OUTPUT INSERTED.ClosingBalance
                    WHERE ProductID = @productId
                `);

            if (stockResult.recordset.length > 0 && stockResult.recordset[0].ClosingBalance < 0) {
                await transaction.rollback();
                return res.status(400).json({ error: `Insufficient stock for Product ID: ${productId}. Cannot dispatch.` });
            }
        }

        // C. Update Sales Order Status
        await new sql.Request(transaction)
            .input('soId', sql.Int, soId)
            .query(`
                UPDATE mridul.SalesOrderHeader 
                SET Status = 'Dispatched' 
                WHERE SO_ID = @soId
            `);

        await transaction.commit(); 
        return res.status(201).json({ message: 'Goods dispatched and inventory deducted successfully!' });

    } catch (err) {
        console.error('SQL CRASH TRACE:', err.message);
        if (transaction) {
            try { await transaction.rollback(); } catch (rollbackErr) { }
        }
        return res.status(500).json({ error: `Database Error: ${err.message}` });
    }
});
// --- SERVE STATIC FRONTEND ASSETS ---
const frontendDistPath = path.join(__dirname, '../frontend/dist');
app.use(express.static(frontendDistPath));

// --- REACT ROUTER CATCH-ALL ---
app.get('*', (req, res) => {
    res.sendFile(path.join(frontendDistPath, 'index.html'), (err) => {
        if (err) {
            // NAYA ERROR MESSAGE
            res.status(500).send(`Path Error: Server is looking for frontend at -> ${frontendDistPath}`);
        }
    });
});
const PORT = process.env.PORT || 5000; 
app.listen(PORT, () => {
  console.log(`Server is running smoothly on port ${PORT}`);
});
