import PDFDocument from 'pdfkit';

/**
 * Prevent CSV formula injection (Excel DDE/formula execution).
 */
function csvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generate UTF-8 BOM CSV export of student exam results.
 */
export function generateCsvReport(rows = []) {
  const headers = [
    'No',
    'Nama Siswa',
    'NIS',
    'Email',
    'Nama Ujian',
    'Status',
    'Skor Otomatis (PG/BS)',
    'Maks Otomatis',
    'Skor Esai',
    'Maks Esai',
    'Nilai Akhir (0-100)',
    'Status Esai',
    'Pindah Tab',
    'Waktu Mulai',
    'Waktu Selesai',
  ];

  const lines = [headers.map(csvCell).join(',')];
  rows.forEach((r, idx) => {
    lines.push(
      [
        idx + 1,
        r.studentName || '-',
        r.studentNis || '-',
        r.studentEmail || '-',
        r.examTitle || '-',
        r.status === 'submitted' ? 'Selesai' : 'Mengerjakan',
        r.autoScore ?? 0,
        r.autoMaxScore ?? 0,
        r.essayScore ?? 0,
        r.essayMaxScore ?? 0,
        r.finalScore ?? 0,
        r.essayGraded ? 'Selesai Dinilai' : 'Menunggu Penilaian Esai',
        r.tabSwitchCount ?? 0,
        r.startedAt || '-',
        r.submittedAt || '-',
      ]
        .map(csvCell)
        .join(',')
    );
  });

  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Generate a clean PDF grade report Buffer via PDFKit.
 */
export function generatePdfReport({ title = 'Laporan Nilai Ujian — ExamHub', subtitle = '', rows = [] }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header bar
    doc.rect(0, 0, doc.page.width, 78).fill('#9F2D3A');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18).text(title, 40, 22);
    doc
      .fillColor('#FDE68A')
      .font('Helvetica')
      .fontSize(10)
      .text(subtitle || `Dicetak pada ${new Date().toLocaleString('id-ID')}`, 40, 48);

    doc.moveDown(2.6);

    // Summary stats
    const submitted = rows.filter((r) => r.status === 'submitted');
    const avg =
      submitted.length > 0
        ? (submitted.reduce((acc, r) => acc + Number(r.finalScore || 0), 0) / submitted.length).toFixed(2)
        : '0.00';

    doc
      .fillColor('#1E293B')
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(`Total Peserta: ${rows.length}   |   Selesai: ${submitted.length}   |   Rata-rata Nilai: ${avg}`, 40, 96);

    // Table header
    const startY = 122;
    const cols = [
      { label: 'No', x: 40, w: 28 },
      { label: 'Nama Siswa', x: 68, w: 130 },
      { label: 'NIS', x: 198, w: 58 },
      { label: 'Nama Ujian', x: 256, w: 135 },
      { label: 'PG/BS', x: 391, w: 46 },
      { label: 'Esai', x: 437, w: 40 },
      { label: 'Nilai', x: 477, w: 42 },
      { label: 'Status', x: 519, w: 45 },
    ];

    const drawHeader = (y) => {
      doc.rect(40, y, 520, 22).fill('#F3EFE6');
      doc.fillColor('#1E293B').font('Helvetica-Bold').fontSize(8.5);
      for (const c of cols) {
        doc.text(c.label, c.x + 3, y + 6, { width: c.w - 4, ellipsis: true });
      }
      return y + 24;
    };

    let y = drawHeader(startY);
    doc.font('Helvetica').fontSize(8.5);

    if (rows.length === 0) {
      doc.fillColor('#64748B').text('Belum ada data nilai sesuai filter yang dipilih.', 40, y + 12);
    } else {
      rows.forEach((r, idx) => {
        if (y > doc.page.height - 64) {
          doc.addPage();
          y = drawHeader(40);
          doc.font('Helvetica').fontSize(8.5);
        }
        if (idx % 2 === 1) {
          doc.rect(40, y - 2, 520, 20).fill('#FAF8F3');
        }
        doc.fillColor('#1E293B');
        const statusText = r.status !== 'submitted' ? 'Aktif' : r.essayGraded ? 'Final' : 'Esai?';
        const vals = [
          String(idx + 1),
          String(r.studentName || '-'),
          String(r.studentNis || '-'),
          String(r.examTitle || '-'),
          `${r.autoScore ?? 0}/${r.autoMaxScore ?? 0}`,
          `${r.essayScore ?? 0}/${r.essayMaxScore ?? 0}`,
          String(r.finalScore ?? 0),
          statusText,
        ];
        vals.forEach((v, ci) => {
          doc.text(v, cols[ci].x + 3, y + 3, { width: cols[ci].w - 4, ellipsis: true, lineBreak: false });
        });
        y += 20;
      });
    }

    doc.end();
  });
}
