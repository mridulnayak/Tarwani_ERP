import { useState, useEffect } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { API_BASE_URL } from '../config';

export default function DispatchHistoryReport({ onGoBack }) {
  const today = new Date().toISOString().slice(0, 10);
  const firstOfMonth = `${today.slice(0, 7)}-01`;

  // Filters
  const [fromDate, setFromDate] = useState(firstOfMonth);
  const [toDate, setToDate] = useState(today);
  const [products, setProducts] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [itemSearch, setItemSearch] = useState('');

  // Report Data & Pagination
  const [rows, setRows] = useState([]);
  const [totalOpeningBalance, setTotalOpeningBalance] = useState(0);
  const [totalDispatchMade, setTotalDispatchMade] = useState(0);
  const [pageSize, setPageSize] = useState(15);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);

  // Load Product/Item checklist on mount
  useEffect(() => {
    const fetchProducts = async () => {
      try {
        const token = localStorage.getItem('erp_token');
        const res = await fetch(`${API_BASE_URL}/products`, {
          headers: { 'x-access-token': token }
        });
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data) ? data : [];
          setProducts(list);
          setSelectedIds(list.map((p) => p.ProductID)); // Default: Select All
        }
      } catch (err) {
        console.error('Error loading products:', err);
      }
    };
    fetchProducts();
  }, []);

  const filteredProducts = products.filter((p) =>
    `${p.ProductName} ${p.BrandName || ''}`.toLowerCase().includes(itemSearch.toLowerCase())
  );

  const allSelected =
    filteredProducts.length > 0 &&
    filteredProducts.every((p) => selectedIds.includes(p.ProductID));

  const toggleSelectAll = () => {
    if (allSelected) {
      const visibleIds = new Set(filteredProducts.map((p) => p.ProductID));
      setSelectedIds(selectedIds.filter((id) => !visibleIds.has(id)));
    } else {
      const merged = new Set([...selectedIds, ...filteredProducts.map((p) => p.ProductID)]);
      setSelectedIds(Array.from(merged));
    }
  };

  const toggleItem = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // RUN REPORT
  const handleRun = async () => {
    if (selectedIds.length === 0) return alert('Please select at least one item.');
    setLoading(true);
    setCurrentPage(1);

    try {
      const token = localStorage.getItem('erp_token');
      const res = await fetch(`${API_BASE_URL}/reports/dispatch-history`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': token
        },
        body: JSON.stringify({ from: fromDate, to: toDate, productIds: selectedIds })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to run report');

      setRows(data.rows || []);
      setTotalOpeningBalance(data.totalOpeningBalance || 0);
      setTotalDispatchMade(data.totalDispatchMade || 0);
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  };

  // PRINT (Mobile/Capacitor-safe PDF)
  const handlePrintPDF = () => {
    if (rows.length === 0) return alert('Run the report first to print.');

    const doc = new jsPDF('landscape');
    doc.setFontSize(16);
    doc.setTextColor(30, 64, 175);
    doc.text('TARWANI SOAPS — BRAND / ITEM WISE DISPATCH REPORT', 14, 16);

    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text(`Date Range: ${fromDate} to ${toDate}`, 14, 23);
    doc.text(
      `Total Opening Balance: ${totalOpeningBalance.toFixed(2)}   |   Total Dispatch Made: ${totalDispatchMade.toFixed(2)}`,
      14,
      29
    );

    autoTable(doc, {
      startY: 34,
      headStyles: { fillColor: [30, 64, 175], textColor: [255, 255, 255] },
      head: [['Dispatch No', 'Date', 'SO No', 'Customer', 'Brand', 'Product', 'Qty', 'Vehicle', 'By']],
      body: rows.map((r) => [
        r.DispatchNo,
        r.DispatchDate,
        r.SONumber,
        r.CustomerName,
        r.BrandName,
        r.ProductName,
        r.DispatchedQty,
        r.VehicleNumber,
        r.DispatchedBy
      ]),
      theme: 'grid'
    });

    doc.save(`Dispatch_History_${fromDate}_to_${toDate}.pdf`);
  };

  // EXPORT EXCEL
  const handleExportExcel = () => {
    if (rows.length === 0) return alert('No data to export.');
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Dispatch History');
    XLSX.writeFile(wb, `Dispatch_History_${fromDate}_to_${toDate}.xlsx`);
  };

  // Pagination Math
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const paginatedRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-8">
      {/* TOP BANNER */}
      <div className="bg-gradient-to-r from-blue-700 to-indigo-600 text-white px-5 py-3.5 flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-sm md:text-base font-bold uppercase tracking-wider">
          Brand / Item Wise Dispatch Report
        </h2>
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

      {/* RESPONSIVE SPLIT LAYOUT (Stacks on Mobile APK, Sidebar on Desktop) */}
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

          {/* BRAND / ITEM CHECKLIST */}
          <div className="space-y-2">
            <div className="bg-blue-600 text-white text-xs font-bold uppercase px-3 py-1.5 rounded text-center">
              Brand / Item List ({selectedIds.length})
            </div>

            <label className="flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                className="rounded text-blue-600"
              />
              Select All
            </label>

            <input
              type="text"
              placeholder="Search items..."
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              className="w-full p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
            />

            <div className="max-h-56 overflow-y-auto bg-white border border-gray-200 rounded p-2 space-y-1.5">
              {filteredProducts.map((p) => (
                <label
                  key={p.ProductID}
                  className="flex items-center gap-2 text-xs text-gray-800 font-semibold cursor-pointer hover:bg-blue-50 p-1 rounded"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(p.ProductID)}
                    onChange={() => toggleItem(p.ProductID)}
                    className="rounded text-blue-600"
                  />
                  <span className="truncate">{p.ProductName}</span>
                </label>
              ))}
              {filteredProducts.length === 0 && (
                <p className="text-xs text-gray-400 text-center py-4">No matching items</p>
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
          {/* TOP BAR: PAGE SIZE & SUMMARY TOTALS */}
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

            <div className="space-y-1 text-xs sm:text-right w-full sm:w-auto">
              <div className="flex sm:justify-end justify-between gap-6">
                <span className="font-semibold text-gray-600">Total Opening Balance :</span>
                <span className="font-black text-red-600">{totalOpeningBalance.toFixed(2)}</span>
              </div>
              <div className="flex sm:justify-end justify-between gap-6">
                <span className="font-semibold text-gray-600">Total Dispatch Made :</span>
                <span className="font-black text-red-600">{totalDispatchMade.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* DATA TABLE */}
          <div className="w-full overflow-x-auto border border-gray-200 rounded-xl">
            <table className="w-full text-left text-xs text-gray-700">
              <thead className="bg-gray-100 text-gray-600 uppercase border-b border-gray-200">
                <tr>
                  <th className="px-4 py-3 font-bold">Dispatch No</th>
                  <th className="px-4 py-3 font-bold">Date</th>
                  <th className="px-4 py-3 font-bold">SO No</th>
                  <th className="px-4 py-3 font-bold">Customer</th>
                  <th className="px-4 py-3 font-bold">Product</th>
                  <th className="px-4 py-3 font-bold text-right">Qty</th>
                  <th className="px-4 py-3 font-bold">Vehicle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {paginatedRows.map((r) => (
                  <tr key={r.DispatchID} className="hover:bg-gray-50 bg-white">
                    <td className="px-4 py-3 font-bold text-blue-600">{r.DispatchNo}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{r.DispatchDate}</td>
                    <td className="px-4 py-3 font-semibold">{r.SONumber}</td>
                    <td className="px-4 py-3 font-semibold text-gray-900">{r.CustomerName}</td>
                    <td className="px-4 py-3">{r.ProductName}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-gray-900">{r.DispatchedQty}</td>
                    <td className="px-4 py-3 font-mono">{r.VehicleNumber}</td>
                  </tr>
                ))}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan="7" className="px-4 py-10 text-center text-gray-400">
                      Select date range & items, then click <strong>Run</strong> to view dispatch history.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION CONTROLS */}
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
                <span className="px-2 py-1 font-bold">
                  {currentPage} / {totalPages}
                </span>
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