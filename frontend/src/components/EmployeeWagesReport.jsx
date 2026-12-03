import { useState, useEffect } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { API_BASE_URL } from '../config';

export default function EmployeeWagesReport({ onGoBack }) {
  const today = new Date().toISOString().slice(0, 10);
  const firstOfMonth = `${today.slice(0, 7)}-01`;

  // Filters
  const [fromDate, setFromDate] = useState(firstOfMonth);
  const [toDate, setToDate] = useState(today);
  const [consolidated, setConsolidated] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [products, setProducts] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [empSearch, setEmpSearch] = useState('');

  // Quick Wage Entry Form Toggle
  const [showAddForm, setShowAddForm] = useState(false);
  const [wageForm, setWageForm] = useState({
    workDate: today,
    employeeId: '',
    productId: '',
    packedQty: '',
    ratePerUnit: '',
    otherCharges: '0',
    remarks: ''
  });

  // Report Data & Pagination
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState({
    totalPackedQty: 0,
    totalPackingAmount: 0,
    totalOtherCharges: 0,
    amountPayable: 0
  });
  const [pageSize, setPageSize] = useState(15);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);

  const loadMasterLists = async () => {
    try {
      const token = localStorage.getItem('erp_token');
      const [partyRes, prodRes] = await Promise.all([
        fetch(`${API_BASE_URL}/parties`, { headers: { 'x-access-token': token } }),
        fetch(`${API_BASE_URL}/products`, { headers: { 'x-access-token': token } })
      ]);

      if (partyRes.ok) {
        const partyData = await partyRes.json();
        const empList = Array.isArray(partyData)
          ? partyData.filter((p) => p.PartyType === 'Employee')
          : [];
        setEmployees(empList);
        setSelectedIds(empList.map((e) => e.PartyID));
      }

      if (prodRes.ok) {
        const prodData = await prodRes.json();
        setProducts(Array.isArray(prodData) ? prodData : []);
      }
    } catch (err) {
      console.error('Error loading master lists:', err);
    }
  };

  useEffect(() => {
    loadMasterLists();
  }, []);

  const filteredEmployees = employees.filter((e) =>
    (e.PartyName || '').toLowerCase().includes(empSearch.toLowerCase())
  );

  const allSelected =
    filteredEmployees.length > 0 &&
    filteredEmployees.every((e) => selectedIds.includes(e.PartyID));

  const toggleSelectAll = () => {
    if (allSelected) {
      const visibleIds = new Set(filteredEmployees.map((e) => e.PartyID));
      setSelectedIds(selectedIds.filter((id) => !visibleIds.has(id)));
    } else {
      const merged = new Set([...selectedIds, ...filteredEmployees.map((e) => e.PartyID)]);
      setSelectedIds(Array.from(merged));
    }
  };

  const toggleEmployee = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // RUN REPORT
  const handleRun = async () => {
    if (selectedIds.length === 0) return alert('Please select at least one employee.');
    setLoading(true);
    setCurrentPage(1);

    try {
      const token = localStorage.getItem('erp_token');
      const res = await fetch(`${API_BASE_URL}/reports/employee-wages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': token
        },
        body: JSON.stringify({
          from: fromDate,
          to: toDate,
          employeeIds: selectedIds,
          consolidated
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load wages report');

      setRows(data.rows || []);
      setSummary({
        totalPackedQty: data.totalPackedQty || 0,
        totalPackingAmount: data.totalPackingAmount || 0,
        totalOtherCharges: data.totalOtherCharges || 0,
        amountPayable: data.amountPayable || 0
      });
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  };

  // SAVE NEW WAGE ENTRY
  const handleSaveWage = async (e) => {
    e.preventDefault();
    try {
      const token = localStorage.getItem('erp_token');
      const res = await fetch(`${API_BASE_URL}/wages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': token
        },
        body: JSON.stringify(wageForm)
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save wage');

      alert('Wage entry saved!');
      setWageForm({
        workDate: today,
        employeeId: '',
        productId: '',
        packedQty: '',
        ratePerUnit: '',
        otherCharges: '0',
        remarks: ''
      });
      setShowAddForm(false);
      handleRun();
    } catch (err) {
      alert(err.message);
    }
  };

  // PRINT PDF
  const handlePrintPDF = () => {
    if (rows.length === 0) return alert('Run the report first to print.');

    const doc = new jsPDF('landscape');
    doc.setFontSize(16);
    doc.setTextColor(30, 64, 175);
    doc.text(
      `TARWANI SOAPS — EMPLOYEE WAGES HISTORY (${consolidated ? 'CONSOLIDATED' : 'DETAILED'})`,
      14,
      16
    );

    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text(`Date Range: ${fromDate} to ${toDate}`, 14, 23);
    doc.text(
      `Packed Qty: ${summary.totalPackedQty.toFixed(2)} | Packing Amt: Rs.${summary.totalPackingAmount.toFixed(2)} | Other: Rs.${summary.totalOtherCharges.toFixed(2)} | Payable: Rs.${summary.amountPayable.toFixed(2)}`,
      14,
      29
    );

    const head = consolidated
      ? [['Employee', 'Entries', 'Total Packed Qty', 'Packing Amount', 'Other Charges', 'Amount Payable']]
      : [['Date', 'Employee', 'Product', 'Packed Qty', 'Rate', 'Packing Amt', 'Other Charges', 'Payable']];

    const body = consolidated
      ? rows.map((r) => [
          r.EmployeeName,
          r.EntriesCount,
          Number(r.PackedQty).toFixed(2),
          Number(r.PackingAmount).toFixed(2),
          Number(r.OtherCharges).toFixed(2),
          Number(r.AmountPayable).toFixed(2)
        ])
      : rows.map((r) => [
          r.WorkDate,
          r.EmployeeName,
          r.ProductName,
          Number(r.PackedQty).toFixed(2),
          Number(r.RatePerUnit).toFixed(2),
          Number(r.PackingAmount).toFixed(2),
          Number(r.OtherCharges).toFixed(2),
          Number(r.AmountPayable).toFixed(2)
        ]);

    autoTable(doc, {
      startY: 34,
      headStyles: { fillColor: [30, 64, 175], textColor: [255, 255, 255] },
      head,
      body,
      theme: 'grid'
    });

    doc.save(`Employee_Wages_${fromDate}_to_${toDate}.pdf`);
  };

  // EXPORT EXCEL
  const handleExportExcel = () => {
    if (rows.length === 0) return alert('No data to export.');
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Employee Wages');
    XLSX.writeFile(wb, `Employee_Wages_${fromDate}_to_${toDate}.xlsx`);
  };

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const paginatedRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-8">
      {/* BANNER */}
      <div className="bg-gradient-to-r from-blue-700 to-indigo-600 text-white px-5 py-3.5 flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-sm md:text-base font-bold uppercase tracking-wider">
          Employee Wages History
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddForm(!showAddForm)}
            className="px-3 py-1 bg-green-500 hover:bg-green-600 text-white text-xs font-bold rounded transition-colors"
          >
            {showAddForm ? '✕ Close Entry' : '+ Log Wage Entry'}
          </button>
          {onGoBack && (
            <button
              type="button"
              onClick={onGoBack}
              className="px-3 py-1 bg-white/20 hover:bg-white/30 text-white text-xs font-bold rounded transition-colors"
            >
              ← Go Back
            </button>
          )}
        </div>
      </div>

      {/* QUICK WAGE ENTRY FORM */}
      {showAddForm && (
        <form onSubmit={handleSaveWage} className="p-4 bg-blue-50 border-b border-blue-200">
          <h3 className="text-xs font-black text-blue-900 uppercase mb-3">Record Daily Packing Wage</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <input
              type="date"
              value={wageForm.workDate}
              onChange={(e) => setWageForm({ ...wageForm, workDate: e.target.value })}
              className="p-2 bg-white border border-gray-300 rounded text-xs text-gray-900"
              required
            />
            <select
              value={wageForm.employeeId}
              onChange={(e) => setWageForm({ ...wageForm, employeeId: e.target.value })}
              className="p-2 bg-white border border-gray-300 rounded text-xs text-gray-900"
              required
            >
              <option value="">Select Employee *</option>
              {employees.map((e) => (
                <option key={e.PartyID} value={e.PartyID}>{e.PartyName}</option>
              ))}
            </select>
            <select
              value={wageForm.productId}
              onChange={(e) => setWageForm({ ...wageForm, productId: e.target.value })}
              className="p-2 bg-white border border-gray-300 rounded text-xs text-gray-900"
            >
              <option value="">Product (Optional)</option>
              {products.map((p) => (
                <option key={p.ProductID} value={p.ProductID}>{p.ProductName}</option>
              ))}
            </select>
            <input
              type="number"
              step="0.01"
              placeholder="Packed Qty *"
              value={wageForm.packedQty}
              onChange={(e) => setWageForm({ ...wageForm, packedQty: e.target.value })}
              className="p-2 bg-white border border-gray-300 rounded text-xs text-gray-900"
              required
            />
            <input
              type="number"
              step="0.01"
              placeholder="Rate / Unit (₹) *"
              value={wageForm.ratePerUnit}
              onChange={(e) => setWageForm({ ...wageForm, ratePerUnit: e.target.value })}
              className="p-2 bg-white border border-gray-300 rounded text-xs text-gray-900"
              required
            />
            <input
              type="number"
              step="0.01"
              placeholder="Other Charges (₹)"
              value={wageForm.otherCharges}
              onChange={(e) => setWageForm({ ...wageForm, otherCharges: e.target.value })}
              className="p-2 bg-white border border-gray-300 rounded text-xs text-gray-900"
            />
          </div>
          <div className="flex justify-end mt-3">
            <button
              type="submit"
              className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded shadow-sm"
            >
              Save Wage Entry
            </button>
          </div>
        </form>
      )}

      {/* MAIN SPLIT LAYOUT */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 p-4 md:p-6">
        
        {/* LEFT FILTER PANEL */}
        <div className="lg:col-span-4 xl:col-span-3 space-y-4 border border-gray-200 rounded-xl p-4 bg-gray-50">
          <h3 className="text-xs font-black text-gray-700 uppercase tracking-wider text-center">
            Filters Available
          </h3>

          {/* DATE RANGE */}
          <div className="space-y-2">
            <div className="bg-blue-600 text-white text-xs font-bold uppercase px-3 py-1.5 rounded text-center">
              Date Range
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-gray-600 w-10">From</label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="flex-1 p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-gray-600 w-10">To</label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="flex-1 p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
              />
            </div>
          </div>

          {/* CONSOLIDATED CHECKBOX */}
          <label className="flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={consolidated}
              onChange={(e) => setConsolidated(e.target.checked)}
              className="rounded accent-blue-600"
            />
            Show Me Consolidated
          </label>

          {/* EMPLOYEE CHECKLIST */}
          <div className="space-y-2">
            <div className="bg-blue-600 text-white text-xs font-bold uppercase px-3 py-1.5 rounded text-center">
              Employee List Available ({selectedIds.length})
            </div>

            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                  className="rounded accent-blue-600"
                />
                Select All
              </label>
              <button
                type="button"
                onClick={loadMasterLists}
                className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold rounded"
              >
                Load
              </button>
            </div>

            <input
              type="text"
              placeholder="Search employees..."
              value={empSearch}
              onChange={(e) => setEmpSearch(e.target.value)}
              className="w-full p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
            />

            <div className="max-h-56 overflow-y-auto bg-white border border-gray-200 rounded p-2 space-y-1.5">
              {filteredEmployees.map((emp) => (
                <label
                  key={emp.PartyID}
                  className="flex items-center gap-2 text-xs text-gray-800 font-semibold cursor-pointer hover:bg-blue-50 p-1 rounded"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(emp.PartyID)}
                    onChange={() => toggleEmployee(emp.PartyID)}
                    className="rounded accent-blue-600"
                  />
                  <span className="truncate">{emp.PartyName}</span>
                </label>
              ))}
              {filteredEmployees.length === 0 && (
                <p className="text-xs text-gray-400 text-center py-4">No employees found</p>
              )}
            </div>
          </div>

          {/* ACTION BUTTONS */}
          <div className="grid grid-cols-3 gap-2 pt-2">
            <button
              type="button"
              onClick={handleRun}
              disabled={loading}
              className="py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg shadow-sm"
            >
              {loading ? '...' : 'Run'}
            </button>
            <button
              type="button"
              onClick={handlePrintPDF}
              className="py-2 bg-gray-800 hover:bg-gray-900 text-white text-xs font-bold rounded-lg shadow-sm"
            >
              Print
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="py-2 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-lg shadow-sm"
            >
              Excel
            </button>
          </div>
        </div>

        {/* RIGHT RESULTS PANEL */}
        <div className="lg:col-span-8 xl:col-span-9 flex flex-col gap-4">
          {/* PAGE SIZE & 4 WAGE SUMMARY TOTALS */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-gray-50 p-4 rounded-xl border border-gray-200">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-gray-600">Page Size</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="border border-gray-300 rounded px-2 py-1 text-xs bg-white text-gray-900 font-semibold"
              >
                <option value={15}>15</option>
                <option value={30}>30</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>

            <div className="space-y-1 text-xs w-full sm:w-72">
              <div className="flex justify-between">
                <span className="font-semibold text-gray-600">Total Packed Qty</span>
                <span className="font-black text-gray-900">{summary.totalPackedQty.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold text-gray-600">Total Packing Amount</span>
                <span className="font-black text-gray-900">₹{summary.totalPackingAmount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold text-gray-600">Other Charges</span>
                <span className="font-black text-gray-900">₹{summary.totalOtherCharges.toFixed(2)}</span>
              </div>
              <div className="flex justify-between border-t border-gray-300 pt-1">
                <span className="font-bold text-gray-800">Amount Payable</span>
                <span className="font-black text-green-700 text-sm">₹{summary.amountPayable.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* DATA TABLE */}
          <div className="w-full overflow-x-auto border border-gray-200 rounded-xl">
            <table className="w-full text-left text-xs text-gray-700">
              <thead className="bg-gray-100 text-gray-600 uppercase border-b border-gray-200">
                {consolidated ? (
                  <tr>
                    <th className="px-4 py-3 font-bold">Employee</th>
                    <th className="px-4 py-3 font-bold text-right">Entries</th>
                    <th className="px-4 py-3 font-bold text-right">Total Packed Qty</th>
                    <th className="px-4 py-3 font-bold text-right">Packing Amount</th>
                    <th className="px-4 py-3 font-bold text-right">Other Charges</th>
                    <th className="px-4 py-3 font-bold text-right">Amount Payable</th>
                  </tr>
                ) : (
                  <tr>
                    <th className="px-4 py-3 font-bold">Date</th>
                    <th className="px-4 py-3 font-bold">Employee</th>
                    <th className="px-4 py-3 font-bold">Product</th>
                    <th className="px-4 py-3 font-bold text-right">Qty</th>
                    <th className="px-4 py-3 font-bold text-right">Rate</th>
                    <th className="px-4 py-3 font-bold text-right">Packing Amt</th>
                    <th className="px-4 py-3 font-bold text-right">Other</th>
                    <th className="px-4 py-3 font-bold text-right">Payable</th>
                  </tr>
                )}
              </thead>
              <tbody className="divide-y divide-gray-200">
                {paginatedRows.map((r, idx) =>
                  consolidated ? (
                    <tr key={r.EmployeeID || idx} className="hover:bg-gray-50 bg-white">
                      <td className="px-4 py-3 font-bold text-gray-900">{r.EmployeeName}</td>
                      <td className="px-4 py-3 text-right font-mono">{r.EntriesCount}</td>
                      <td className="px-4 py-3 text-right font-mono">{Number(r.PackedQty).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono">₹{Number(r.PackingAmount).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono">₹{Number(r.OtherCharges).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-green-700">₹{Number(r.AmountPayable).toFixed(2)}</td>
                    </tr>
                  ) : (
                    <tr key={r.WageID || idx} className="hover:bg-gray-50 bg-white">
                      <td className="px-4 py-3 whitespace-nowrap">{r.WorkDate}</td>
                      <td className="px-4 py-3 font-bold text-gray-900">{r.EmployeeName}</td>
                      <td className="px-4 py-3">{r.ProductName}</td>
                      <td className="px-4 py-3 text-right font-mono">{Number(r.PackedQty).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono">₹{Number(r.RatePerUnit).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono">₹{Number(r.PackingAmount).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono">₹{Number(r.OtherCharges).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-green-700">₹{Number(r.AmountPayable).toFixed(2)}</td>
                    </tr>
                  )
                )}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={consolidated ? 6 : 8} className="px-4 py-10 text-center text-gray-400">
                      Select date range & employees, then click <strong>Run</strong> (or use <strong>+ Log Wage Entry</strong> to add records).
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          {rows.length > 0 && (
            <div className="flex justify-between items-center text-xs text-gray-600 px-1">
              <span>
                Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, rows.length)} of {rows.length}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={currentPage === 1}
                  onClick={() => setCurrentPage((p) => p - 1)}
                  className="px-3 py-1 border border-gray-300 rounded bg-white disabled:opacity-40 font-bold"
                >
                  Prev
                </button>
                <span className="px-2 py-1 font-bold">{currentPage} / {totalPages}</span>
                <button
                  type="button"
                  disabled={currentPage === totalPages}
                  onClick={() => setCurrentPage((p) => p + 1)}
                  className="px-3 py-1 border border-gray-300 rounded bg-white disabled:opacity-40 font-bold"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}