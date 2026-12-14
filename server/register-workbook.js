const ExcelJS = require('exceljs');

const colors = { P: 'DCFCE7', L: 'DCFCE7', HD: 'FEF3C7', A: 'FEE2E2', LV: 'DBEAFE', H: 'E5E7EB', WO: 'E5E7EB' };
const dateLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' });
const timeText = value => value ? clock.format(new Date(value)) : '';
const values = totals => [totals.present, totals.late, totals.halfDay, totals.absent, totals.leave,
    totals.attendancePercent === null ? '' : totals.attendancePercent / 100];
const headings = ['Present', 'Late', 'Half days', 'Absent', 'Leaves', 'Attendance %'];

async function registerWorkbook({ dates, rows, dailyTotals }) {
    const book = new ExcelJS.Workbook();
    const register = book.addWorksheet('Register', { views: [{ state: 'frozen', xSplit: 4, ySplit: 1 }] });
    const details = book.addWorksheet('Details', { views: [{ state: 'frozen', ySplit: 1 }] });
    const summary = book.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 1 }] });
    register.addRow(['Employee ID', 'Name', 'Email', 'Department', ...dates.map(date => dateLabel.format(new Date(date))), ...headings]);
    details.addRow(['Date', 'Employee ID', 'Name', 'Email', 'Status', 'Check-in time', 'Check-out time', 'Total hours', 'Verification method', 'Edited by', 'Note']);
    summary.addRow(['Employee ID', 'Name', 'Email', ...headings]);
    for (const employee of rows) {
        const identity = [employee.employeeId, employee.fullName, employee.email];
        const row = register.addRow([...identity, employee.department, ...employee.cells.map(cell => cell.code), ...values(employee.totals)]);
        row.getCell(4 + dates.length + headings.length).numFmt = '0.0%';
        employee.cells.forEach((cell, index) => {
            const color = colors[cell.code];
            if (color) {
                const entry = row.getCell(5 + index);
                entry.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${color}` } };
                entry.alignment = { horizontal: 'center' };
                if (cell.code === 'L') entry.border = { bottom: { style: 'medium', color: { argb: 'FFF59E0B' } } };
            }
            details.addRow([cell.date, ...identity, cell.status || '', timeText(cell.checkIn), timeText(cell.checkOut),
                cell.workedSeconds == null ? '' : cell.workedSeconds / 3600,
                [cell.verification, cell.checkoutVerification && `Out: ${cell.checkoutVerification}`].filter(Boolean).join(' · '),
                cell.editedBy || '', cell.note || '']).getCell(8).numFmt = '0.00';
        });
        summary.addRow([...identity, ...values(employee.totals)]).getCell(3 + headings.length).numFmt = '0.0%';
    }
    register.addRow(['', 'Daily present', '', '', ...dailyTotals]);
    for (const sheet of book.worksheets) {
        sheet.getRow(1).eachCell(cell => {
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1747A6' } };
        });
    }
    register.columns = [14, 24, 32, 20, ...dates.map(() => 9), 11, 9, 12, 9, 9, 16].map(width => ({ width }));
    details.columns = [14, 14, 24, 32, 16, 17, 17, 13, 35, 24, 42].map(width => ({ width }));
    summary.columns = [14, 24, 32, 11, 9, 12, 9, 9, 16].map(width => ({ width }));
    return Buffer.from(await book.xlsx.writeBuffer());
}

module.exports = { registerWorkbook };
