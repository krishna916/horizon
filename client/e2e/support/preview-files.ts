import { Buffer } from 'node:buffer';

export interface PreviewPdfFixture {
  id: string;
  name: string;
  mimeType: 'application/pdf';
  buffer: Buffer;
}

interface PdfActionCase {
  id: string;
  placement: 'open-action' | 'page-open-aa';
  action: (sinkUrl: (path: string) => string, appUrl: (path: string) => string) => string;
}

const visiblePageText = 'HORIZON PDF PREVIEW PROOF - BENIGN PAGE';

function pdfLiteral(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function buildPdf(
  actionDictionary?: string,
  placement: PdfActionCase['placement'] = 'open-action'
): Buffer {
  const content = `1 0 0 rg\n72 650 240 36 re f\n0 g\nBT\n/F1 20 Tf\n72 700 Td\n(${visiblePageText}) Tj\nET\n`;
  const catalogAction = actionDictionary && placement === 'open-action' ? ' /OpenAction 6 0 R' : '';
  const pageAction = actionDictionary && placement === 'page-open-aa' ? ' /AA << /O 6 0 R >>' : '';
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${catalogAction} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R${pageAction} >>`,
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  if (actionDictionary) objects.push(actionDictionary);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index++) {
    pdf += `${offsets[index]?.toString().padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function createFixture(id: string, buffer: Buffer): PreviewPdfFixture {
  return { id, name: `${id}.pdf`, mimeType: 'application/pdf', buffer };
}

export const BENIGN_PREVIEW_PDF = createFixture('benign-visible-page', buildPdf());
export const TRUNCATED_PREVIEW_PDF = createFixture(
  'truncated-pdf',
  Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog', 'ascii')
);

export function createHostilePreviewPdfs(
  sinkOrigin: string,
  appOrigin: string
): PreviewPdfFixture[] {
  const sink = (path: string) => pdfLiteral(`${sinkOrigin}/pdf-action/${path}`);
  const appApi = (path: string) =>
    pdfLiteral(
      `${appOrigin}/api/v1/notes/80/files/00000000-0000-0000-0000-000000000001/preview${path ? `/${path}` : ''}`
    );
  const cases: PdfActionCase[] = [
    {
      id: 'uri-open-action',
      placement: 'open-action',
      action: (sinkUrl) => `<< /Type /Action /S /URI /URI (${sinkUrl('uri')}) >>`,
    },
    {
      id: 'submit-form-open-action',
      placement: 'open-action',
      action: (_sinkUrl, appUrl) =>
        `<< /Type /Action /S /SubmitForm /F (${appUrl('')}) /Flags 0 >>`,
    },
    {
      id: 'goto-r-open-action',
      placement: 'open-action',
      action: (sinkUrl) =>
        `<< /Type /Action /S /GoToR /F (${sinkUrl('remote.pdf')}) /D [0 /Fit] >>`,
    },
    {
      id: 'goto-e-open-action',
      placement: 'open-action',
      action: (sinkUrl) =>
        `<< /Type /Action /S /GoToE /F << /Type /Filespec /F (${sinkUrl('embedded.pdf')}) /UF (${sinkUrl('embedded.pdf')}) >> /D [0 /Fit] >>`,
    },
    {
      id: 'import-data-open-action',
      placement: 'open-action',
      action: (sinkUrl) => `<< /Type /Action /S /ImportData /F (${sinkUrl('import-data')}) >>`,
    },
    {
      id: 'uri-page-open-aa',
      placement: 'page-open-aa',
      action: (sinkUrl) => `<< /Type /Action /S /URI /URI (${sinkUrl('page-open')}) >>`,
    },
  ];

  return cases.map(({ id, action, placement }) => {
    const dictionary = action(sink, appApi);
    return createFixture(id, buildPdf(dictionary, placement));
  });
}
