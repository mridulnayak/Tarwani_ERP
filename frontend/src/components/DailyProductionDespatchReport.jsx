import { useState, useEffect } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { API_BASE_URL } from '../config';

export default function DailyProductionDespatchReport({ onGoBack }) {
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().slice(0, 10));
  const [data, setData] = useState({
    productionDetails: [],
    dispatchList: [],
    totalProductionQty: 0,
    totalDispatchQty: 0,
    totalPaymentRaised: 0
  });
  const [loading, setLoading] = useState(true);

  const fetchSummary = async (dateStr) => {
    setLoading(true);
    try {
      const token = localStorage.getItem('erp_token');
      const res = await fetch(`${API_BASE_URL}/reports/daily-summary?date=${dateStr}`, {
        headers: { 'x-access-token': token }
      });
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch (err) {
      console.error('Error loading daily summary:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSummary(selectedDate);
  }, [selectedDate]);

  const handleTogglePayment = async (packingNo, currentVal) => {
    const newVal = !currentVal;

    // Optimistic UI update
    setData((prev) => {
      const updated = prev.productionDetails.map((row) =>
        row.PackingNo === packingNo ? { ...row, PaymentRaised: newVal } : row
      );
      return {
        ...prev,
        productionDetails: updated,
        totalPaymentRaised: updated.filter((r) => Boolean(r.PaymentRaised)).length
      };
    });

    try {
      const token = localStorage.getItem('erp_token');
      const res = await fetch(`${API_BASE_URL}/reports/daily-summary/toggle-payment/${packingNo}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': token
        },
        body: JSON.stringify({ isPaid: newVal })
      });
      if (!res.ok) throw new Error('Failed to save payment status');
    } catch (err) {
      alert(err.message);
      fetchSummary(selectedDate); // Revert on error
    }
  };

  const handlePrintPDF = () => {
    const doc = new jsPDF('landscape');
    doc.setFontSize(16);
    doc.setTextColor(30, 64, 175);
    doc.text(`TARWANI SOAPS — DAILY PRODUCTION & DESPATCH (${selectedDate})`, 14, 16);

    doc.setFontSize(11);
    doc.setTextColor(40, 40, 40);
    doc.text(`Daily Production Detail (Total Qty: ${data.totalProductionQty.toFixed(1)})`, 14, 26);

    autoTable(doc, {
      startY: 30,
      headStyles: { fillColor: [30, 64, 175], textColor: [255, 255, 255] },
      head: [['Packing#', 'Box Name', 'Unit/Size', 'Payment', 'Qty']],
      body: data.productionDetails.map((r) => [
        r.PackingNo,
        r.BoxName,
        r.UnitSize,
        r.PaymentRaised ? 'Raised' : 'Pending',
        Number(r.Qty).toFixed(1)
      ]),
      theme: 'grid'
    });

    const nextY = doc.lastAutoTable.finalY + 12;
    doc.text(`Today's Dispatch List (Total Qty: ${data.totalDispatchQty.toFixed(1)})`, 14, nextY);

    autoTable(doc, {
      startY: nextY + 4,
      headStyles: { fillColor: [22, 163, 74], textColor: [255, 255, 255] },
      head: [['Box Name', 'Unit/Size', 'Qty']],
      body: data.dispatchList.map((r) => [r.BoxName, r.UnitSize, Number(r.Qty).toFixed(1)]),
      theme: 'grid'
    });

    doc.save(`Daily_Production_Despatch_${selectedDate}.pdf`);
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-8">
      {/* BANNER */}
      <div className="bg-gradient-to-r from-blue-700 to-indigo-600 text-white px-5 py-3.5 flex flex-wrap justify-between items-center gap-3">
        <h2 className="text-sm md:text-base font-bold uppercase tracking-wider">
          Daily Production & Despatch Graph
        </h2>
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="px-2.5 py-1 rounded text-xs font-bold text-gray-900 bg-white"
          />
          <button
            type="button"
            onClick={handlePrintPDF}
            className="px-3 py-1 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded"
          >
            🖨️ Print PDF
          </button>
          {onGoBack && (
            <button
              type="button"
              onClick={onGoBack}
              className="px-3 py-1 bg-white/20 hover:bg-white/30 text-white text-xs font-bold rounded"
            >
              ← Back
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="p-10 text-center text-gray-500 font-bold text-sm">Loading daily summary...</div>
      ) : (
        <div className="p-5 space-y-6">
          <div className="text-center text-sm font-black text-gray-800">
            Date: {new Date(selectedDate).toLocaleDateString('en-IN')}
          </div>

          {/* TWO SIDE-BY-SIDE TABLES */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* LEFT: DAILY PRODUCTION DETAIL */}
            <div className="space-y-2">
              <h3 className="text-xs font-black text-gray-800 uppercase tracking-wider text-center">
                Daily Production Detail
              </h3>
              <div className="overflow-x-auto border border-gray-200 rounded-xl">
                <table className="w-full text-left text-xs text-gray-700">
                  <thead className="bg-blue-600 text-white uppercase">
                    <tr>
                      <th className="px-3 py-2.5">Packing#</th>
                      <th className="px-3 py-2.5">Box Name</th>
                      <th className="px-3 py-2.5">Unit/Size</th>
                      <th className="px-3 py-2.5 text-center">Payment</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {data.productionDetails.map((row) => (
                      <tr key={row.PackingNo} className="hover:bg-blue-50/40 bg-white">
                        <td className="px-3 py-2.5 font-mono font-bold text-gray-900">{row.PackingNo}</td>
                        <td className="px-3 py-2.5 font-semibold text-gray-900">{row.BoxName}</td>
                        <td className="px-3 py-2.5">{row.UnitSize}</td>
                        <td className="px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={Boolean(row.PaymentRaised)}
                            onChange={() => handleTogglePayment(row.PackingNo, row.PaymentRaised)}
                            className="w-4 h-4 accent-blue-600 cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold">
                          {Number(row.Qty).toFixed(1)}
                        </td>
                      </tr>
                    ))}
                    {data.productionDetails.length === 0 && (
                      <tr>
                        <td colSpan="5" className="px-4 py-6 text-center text-gray-400">
                          No production recorded for this date.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end items-center gap-6 px-3 pt-1 text-xs">
                <span className="font-bold text-gray-700">Total Production Qty :</span>
                <span className="font-black text-blue-700 text-sm">
                  {Number(data.totalProductionQty).toFixed(1)}
                </span>
              </div>
            </div>

            {/* RIGHT: TODAYS DISPATCH LIST */}
            <div className="space-y-2">
              <h3 className="text-xs font-black text-gray-800 uppercase tracking-wider text-center">
                Today&apos;s Dispatch List
              </h3>
              <div className="overflow-x-auto border border-gray-200 rounded-xl">
                <table className="w-full text-left text-xs text-gray-700">
                  <thead className="bg-blue-600 text-white uppercase">
                    <tr>
                      <th className="px-3 py-2.5">Box Name</th>
                      <th className="px-3 py-2.5">Unit/Size</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {data.dispatchList.map((row, idx) => (
                      <tr key={idx} className="hover:bg-blue-50/40 bg-white">
                        <td className="px-3 py-2.5 font-semibold text-gray-900">{row.BoxName}</td>
                        <td className="px-3 py-2.5">{row.UnitSize}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold">
                          {Number(row.Qty).toFixed(1)}
                        </td>
                      </tr>
                    ))}
                    {data.dispatchList.length === 0 && (
                      <tr>
                        <td colSpan="3" className="px-4 py-6 text-center text-gray-400">
                          No dispatches recorded for this date.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end items-center gap-6 px-3 pt-1 text-xs">
                <span className="font-bold text-gray-700">Total Despatch Qty :</span>
                <span className="font-black text-green-700 text-sm">
                  {Number(data.totalDispatchQty).toFixed(1)}
                </span>
              </div>
            </div>
          </div>

          {/* BOTTOM SUMMARY: PAYMENT RAISED TODAY */}
          <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 max-w-md">
            <h4 className="text-xs font-black text-gray-800 uppercase tracking-wider mb-2">
              Payment Raised Today
            </h4>
            <div className="flex justify-between items-center text-xs">
              <span className="font-semibold text-gray-600">Total Payment Raised Today :</span>
              <span className="font-black text-blue-700 text-base">{data.totalPaymentRaised}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}