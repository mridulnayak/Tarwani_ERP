import { useState, useEffect } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { API_BASE_URL } from '../config';

export default function ProductMovementReport({ onGoBack }) {
  const today = new Date().toISOString().slice(0, 10);
  const firstOfMonth = `${today.slice(0, 7)}-01`;

  // Date & Cascading Brand -> Item Filters
  const [fromDate, setFromDate] = useState(firstOfMonth);
  const [toDate, setToDate] = useState(today);
  const [brands, setBrands] = useState([]);
  const [products, setProducts] = useState([]);
  const [selectedBrandIds, setSelectedBrandIds] = useState([]);
  const [selectedItemIds, setSelectedItemIds] = useState([]);
  const [itemSearch, setItemSearch] = useState('');

  // Top Table Search Filter (matches screenshot dropdown + search box)
  const [filterField, setFilterField] = useState('ItemName');
  const [filterQuery, setFilterQuery] = useState('');

  // Report Data & Pagination
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState({ totalInward: 0, totalOutward: 0, netMovement: 0 });
  const [pageSize, setPageSize] = useState(15);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);

  // Load Brands & Products on mount
  const loadMasters = async () => {
    try {
      const token = localStorage.getItem('erp_token');
      const [brandRes, prodRes] = await Promise.all([
        fetch(`${API_BASE_URL}/brands`, { headers: { 'x-access-token': token } }),
        fetch(`${API_BASE_URL}/products`, { headers: { 'x-access-token': token } })
      ]);

      if (brandRes.ok) {
        const bData = await brandRes.json();
        const bList = Array.isArray(bData) ? bData : [];
        setBrands(bList);
        setSelectedBrandIds(bList.map((b) => b.BrandID));
      }

      if (prodRes.ok) {
        const pData = await prodRes.json();
        const pList = Array.isArray(pData) ? pData : [];
        setProducts(pList);
        setSelectedItemIds(pList.map((p) => p.ProductID));
      }
    } catch (err) {
      console.error('Error loading brands/products:', err);
    }
  };

  useEffect(() => {
    loadMasters();
  }, []);

  // Brand Checklist Handlers
  const allBrandsSelected =
    brands.length > 0 && brands.every((b) => selectedBrandIds.includes(b.BrandID));

  const toggleAllBrands = () => {
    setSelectedBrandIds(allBrandsSelected ? [] : brands.map((b) => b.BrandID));
  };

  const toggleBrand = (brandId) => {
    setSelectedBrandIds((prev) =>
      prev.includes(brandId) ? prev.filter((id) => id !== brandId) : [...prev, brandId]
    );
  };

  // Load items belonging to selected brands (triggered by the "Load" button)
  const handleLoadItemsByBrand = () => {
    const matchingIds = products
      .filter((p) => selectedBrandIds.length === 0 || selectedBrandIds.includes(p.BrandID))
      .map((p) => p.ProductID);
    setSelectedItemIds(matchingIds);
  };

  // Visible items filtered by selected brands + search box
  const visibleProducts = products.filter((p) => {
    const brandMatch = selectedBrandIds.length === 0 || selectedBrandIds.includes(p.BrandID);
    const searchMatch = (p.ProductName || '').toLowerCase().includes(itemSearch.toLowerCase());
    return brandMatch && searchMatch;
  });

  const allItemsSelected =
    visibleProducts.length > 0 &&
    visibleProducts.every((p) => selectedItemIds.includes(p.ProductID));

  const toggleAllItems = () => {
    if (allItemsSelected) {
      const vis = new Set(visibleProducts.map((p) => p.ProductID));
      setSelectedItemIds(selectedItemIds.filter((id) => !vis.has(id)));
    } else {
      const merged = new Set([...selectedItemIds, ...visibleProducts.map((p) => p.ProductID)]);
      setSelectedItemIds(Array.from(merged));
    }
  };

  const toggleItem = (id) => {
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  // RUN REPORT
  const handleRun = async () => {
    if (selectedItemIds.length === 0) return alert('Please select at least one item.');
    setLoading(true);
    setCurrentPage(1);

    try {
      const token = localStorage.getItem('erp_token');
      const res = await fetch(`${API_BASE_URL}/reports/product-movement`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': token
        },
        body: JSON.stringify({ from: fromDate, to: toDate, productIds: selectedItemIds })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load movement report');

      setRows(data.rows || []);
      setSummary({
        totalInward: data.totalInward || 0,
        totalOutward: data.totalOutward || 0,
        netMovement: data.netMovement || 0
      });
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Apply Top Search Filter
  const displayedRows = rows.filter((r) => {
    if (!filterQuery.trim()) return true;
    const val = String(r[filterField] || '').toLowerCase();
    return val.includes(filterQuery.toLowerCase());
  });

  const totalPages = Math.max(1, Math.ceil(displayedRows.length / pageSize));
  const paginatedRows = displayedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  // PRINT PDF
  const handlePrintPDF = () => {
    if (displayedRows.length === 0) return alert('Run the report first to print.');

    const doc = new jsPDF('landscape');
    doc.setFontSize(16);
    doc.setTextColor(30, 64, 175);
    doc.text('TARWANI SOAPS — PRODUCT MOVEMENT REPORT', 14, 16);

    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text(
      `Date Range: ${fromDate} to ${toDate}  |  Total IN: +${summary.totalInward}  |  Total OUT: -${summary.totalOutward}  |  Net: ${summary.netMovement}`,
      14,
      23
    );

    autoTable(doc, {
      startY: 28,
      headStyles: { fillColor: [30, 64, 175], textColor: [255, 255, 255] },
      head: [['Date', 'Brand', 'Item Name', 'Movement Type', 'Ref No', 'IN Qty', 'OUT Qty', 'Closing Stock']],
      body: displayedRows.map((r) => [
        r.MoveDate,
        r.BrandName,
        r.ItemName,
        r.MovementType,
        r.RefNo,
        r.InQty > 0 ? `+${r.InQty}` : '—',
        r.OutQty > 0 ? `-${r.OutQty}` : '—',
        r.CurrentStock
      ]),
      theme: 'grid'
    });

    doc.save(`Product_Movement_${fromDate}_to_${toDate}.pdf`);
  };

  // EXPORT EXCEL
  const handleExportExcel = () => {
    if (displayedRows.length === 0) return alert('No data to export.');
    const ws = XLSX.utils.json_to_sheet(displayedRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Product Movement');
    XLSX.writeFile(wb, `Product_Movement_${fromDate}_to_${toDate}.xlsx`);
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-8">
      {/* BANNER */}
      <div className="bg-gradient-to-r from-blue-700 to-indigo-600 text-white px-5 py-3.5 flex flex-wrap justify-between items-center gap-2">
        <h2 className="text-sm md:text-base font-bold uppercase tracking-wider">
          Product Movement Report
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
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-gray-600 w-10">From</label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="flex-1 p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-gray-600 w-10">To</label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="flex-1 p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
              />
            </div>
          </div>

          {/* BRAND NAME CHECKLIST */}
          <div className="space-y-2">
            <div className="bg-blue-600 text-white text-xs font-bold uppercase px-3 py-1.5 rounded text-center">
              Brand Name ({selectedBrandIds.length})
            </div>
            <label className="flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
              <input
                type="checkbox"
                checked={allBrandsSelected}
                onChange={toggleAllBrands}
                className="rounded accent-blue-600"
              />
              Select All
            </label>
            <div className="max-h-32 overflow-y-auto bg-white border border-gray-200 rounded p-2 space-y-1">
              {brands.map((b) => (
                <label
                  key={b.BrandID}
                  className="flex items-center gap-2 text-xs text-gray-800 font-semibold cursor-pointer hover:bg-blue-50 p-1 rounded"
                >
                  <input
                    type="checkbox"
                    checked={selectedBrandIds.includes(b.BrandID)}
                    onChange={() => toggleBrand(b.BrandID)}
                    className="rounded accent-blue-600"
                  />
                  <span className="truncate">{b.BrandName}</span>
                </label>
              ))}
            </div>
          </div>

          {/* ITEM LIST AVAILABLE */}
          <div className="space-y-2">
            <div className="bg-blue-600 text-white text-xs font-bold uppercase px-3 py-1.5 rounded text-center">
              Item List Available ({selectedItemIds.length})
            </div>
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allItemsSelected}
                  onChange={toggleAllItems}
                  className="rounded accent-blue-600"
                />
                Select All
              </label>
              <button
                type="button"
                onClick={handleLoadItemsByBrand}
                className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold rounded"
              >
                Load
              </button>
            </div>
            <input
              type="text"
              placeholder="Search items..."
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              className="w-full p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
            />
            <div className="max-h-40 overflow-y-auto bg-white border border-gray-200 rounded p-2 space-y-1">
              {visibleProducts.map((p) => (
                <label
                  key={p.ProductID}
                  className="flex items-center gap-2 text-xs text-gray-800 font-semibold cursor-pointer hover:bg-blue-50 p-1 rounded"
                >
                  <input
                    type="checkbox"
                    checked={selectedItemIds.includes(p.ProductID)}
                    onChange={() => toggleItem(p.ProductID)}
                    className="rounded accent-blue-600"
                  />
                  <span className="truncate">{p.ProductName}</span>
                </label>
              ))}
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
          {/* TOP SEARCH BAR & PAGE SIZE */}
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
            <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
              <select
                value={filterField}
                onChange={(e) => setFilterField(e.target.value)}
                className="border border-gray-300 rounded px-2.5 py-1.5 text-xs bg-white text-gray-900 font-semibold"
              >
                <option value="ItemName">ItemName</option>
                <option value="BrandName">BrandName</option>
                <option value="MovementType">MovementType</option>
                <option value="RefNo">RefNo</option>
              </select>
              <input
                type="text"
                placeholder={`Filter by ${filterField}...`}
                value={filterQuery}
                onChange={(e) => {
                  setFilterQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="flex-1 md:w-56 p-1.5 bg-white border border-gray-300 rounded text-xs text-gray-900"
              />
            </div>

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
          </div>

          {/* SUMMARY STRIP */}
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-center">
              <div className="text-[11px] font-bold text-green-700 uppercase">Total Inward (IN)</div>
              <div className="text-lg font-black text-green-800">+{summary.totalInward}</div>
            </div>
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-center">
              <div className="text-[11px] font-bold text-red-700 uppercase">Total Outward (OUT)</div>
              <div className="text-lg font-black text-red-800">-{summary.totalOutward}</div>
            </div>
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-center">
              <div className="text-[11px] font-bold text-blue-700 uppercase">Net Movement</div>
              <div className="text-lg font-black text-blue-800">
                {summary.netMovement >= 0 ? `+${summary.netMovement}` : summary.netMovement}
              </div>
            </div>
          </div>

          {/* LEDGER TABLE */}
          <div className="w-full overflow-x-auto border border-gray-200 rounded-xl">
            <table className="w-full text-left text-xs text-gray-700">
              <thead className="bg-gray-100 text-gray-600 uppercase border-b border-gray-200">
                <tr>
                  <th className="px-4 py-3 font-bold">Date</th>
                  <th className="px-4 py-3 font-bold">Brand</th>
                  <th className="px-4 py-3 font-bold">Item Name</th>
                  <th className="px-4 py-3 font-bold">Movement Type</th>
                  <th className="px-4 py-3 font-bold">Ref No</th>
                  <th className="px-4 py-3 font-bold text-right">IN</th>
                  <th className="px-4 py-3 font-bold text-right">OUT</th>
                  <th className="px-4 py-3 font-bold text-right">Stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {paginatedRows.map((r, idx) => (
                  <tr key={idx} className="hover:bg-gray-50 bg-white">
                    <td className="px-4 py-3 whitespace-nowrap">{r.MoveDate}</td>
                    <td className="px-4 py-3">{r.BrandName}</td>
                    <td className="px-4 py-3 font-bold text-gray-900">{r.ItemName}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          r.InQty > 0 ? 'bg-green-100 text-green-800' : 'bg-orange-100 text-orange-800'
                        }`}
                      >
                        {r.MovementType}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-blue-600">{r.RefNo}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-green-700">
                      {r.InQty > 0 ? `+${r.InQty}` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-red-600">
                      {r.OutQty > 0 ? `-${r.OutQty}` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-gray-900">
                      {r.CurrentStock}
                    </td>
                  </tr>
                ))}
                {!loading && displayedRows.length === 0 && (
                  <tr>
                    <td colSpan="8" className="px-4 py-10 text-center text-gray-400">
                      Select brands & items, then click <strong>Run</strong> to view stock movement.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          {displayedRows.length > 0 && (
            <div className="flex justify-between items-center text-xs text-gray-600 px-1">
              <span>
                Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, displayedRows.length)} of {displayedRows.length}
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