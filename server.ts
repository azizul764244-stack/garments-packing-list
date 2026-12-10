import express from 'express';
import http from 'http';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

interface UploadedFilePayload {
  name: string;
  mimeType: string;
  base64Data: string;
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const packingListSchema = {
  type: Type.OBJECT,
  properties: {
    header: {
      type: Type.OBJECT,
      properties: {
        buyer: { type: Type.STRING, description: 'Buyer or customer name, empty string if not found.' },
        style: { type: Type.STRING, description: 'Style number or style name, empty string if not found.' },
        po: { type: Type.STRING, description: 'PO number, empty string if not found.' },
        order: { type: Type.STRING, description: 'Order number or order ref, empty string if not found.' },
        shipQty: { type: Type.STRING, description: 'Total ship quantity or order quantity, empty string if not found.' },
        color: { type: Type.STRING, description: 'Main color(s) listed in the header, empty string if not found.' },
      },
      required: ['buyer', 'style', 'po', 'order', 'shipQty', 'color'],
    },
    sizes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Exact list of garment size labels in column order as shown in the document (e.g. ["28","30","32","34","36","38"] or ["S","M","L"] or ["S","M","L","XL","XXL"]). Never invent sizes not present.',
    },
    sizeSummary: {
      type: Type.OBJECT,
      properties: {
        qtyBySize: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Summary QTY per size matching the exact order and length of sizes array. Use "" if not explicitly shown.',
        },
        ctnBySize: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Summary CTN (carton count) per size matching the exact order and length of sizes array. Use "" if not explicitly shown.',
        },
      },
      required: ['qtyBySize', 'ctnBySize'],
    },
    rows: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          color: { type: Type.STRING, description: 'Color name/code for this row, or ""' },
          gw: { type: Type.STRING, description: 'Gross weight (G.W) for this row, or ""' },
          nw: { type: Type.STRING, description: 'Net weight (N.W) for this row, or ""' },
          ctnNo: { type: Type.STRING, description: 'Carton number or range (e.g. "1-10"), or ""' },
          ctn: { type: Type.STRING, description: 'Number of cartons (CTN) in this row, or ""' },
          sizeQuantities: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Quantities for each size in the exact order and length of sizes array. Use "" if blank or zero-blank.',
          },
          total: { type: Type.STRING, description: 'Row total quantity, or ""' },
        },
        required: ['color', 'gw', 'nw', 'ctnNo', 'ctn', 'sizeQuantities', 'total'],
      },
      description: 'All individual line rows from the packing list table (excluding grand total summary rows).',
    },
    totalRow: {
      type: Type.OBJECT,
      properties: {
        gw: { type: Type.STRING },
        nw: { type: Type.STRING },
        ctn: { type: Type.STRING },
        sizeQuantities: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        total: { type: Type.STRING },
      },
      required: ['gw', 'nw', 'ctn', 'sizeQuantities', 'total'],
    },
  },
  required: ['header', 'sizes', 'sizeSummary', 'rows', 'totalRow'],
};

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '25mb' }));

  app.post('/api/parse-packing-list', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.',
        });
      }

      const files = req.body?.files as UploadedFilePayload[] | undefined;
      if (!Array.isArray(files) || files.length === 0) {
        return res.status(400).json({ error: 'No files provided.' });
      }

      if (files.length > 6) {
        return res.status(400).json({ error: 'Please upload up to 6 files at a time.' });
      }

      const parts: Array<
        | { inlineData: { mimeType: string; data: string } }
        | { text: string }
      > = [];

      for (const file of files) {
        if (
          !file ||
          typeof file.base64Data !== 'string' ||
          typeof file.mimeType !== 'string'
        ) {
          return res.status(400).json({ error: 'Invalid file payload.' });
        }
        const isAllowed =
          file.mimeType.startsWith('image/') ||
          file.mimeType === 'application/pdf';
        if (!isAllowed) {
          return res.status(400).json({
            error: `Unsupported file type: ${file.mimeType}. Upload an image or PDF.`,
          });
        }
        parts.push({
          inlineData: {
            mimeType: file.mimeType,
            data: file.base64Data,
          },
        });
      }

      parts.push({
        text: `Extract all structured garment packing list details from the attached image(s)/PDF(s).

Rules:
1. Extract header fields: BUYER, STYLE, PO, ORDER, SHIP QTY (total pcs/qty), COLOR. If a field is missing, return "".
2. Detect the EXACT garment size columns present in the packing list (for example: ["28","30","32","34","36","38"], or ["S","M","L"], or ["XS","S","M","L","XL","XXL"], etc.). Keep the exact order and exact labels from the document. Never replace numeric sizes like 28,30,32 with S,M,L.
3. Extract the SIZE-QTY / CTN summary values per size if shown in a summary box or calculate per-size totals if clearly present. Keep qtyBySize and ctnBySize aligned with the exact length/order of "sizes".
4. Extract every carton/color line row in the packing list table. Keep "sizeQuantities" aligned with the exact length and order of "sizes". Preserve carton ranges like "1-10" in ctnNo.
5. Extract the grand TOTAL row values (gw, nw, ctn, sizeQuantities, total).
6. Return clean strings for all values (no currency or extra commentary).`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: packingListSchema,
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        return res.status(502).json({
          error: 'Could not read packing list data from the uploaded file.',
        });
      }

      const cleanedJson = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

      const parsed = JSON.parse(cleanedJson);
      return res.json(parsed);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to parse packing list.';
      console.error('Error parsing packing list:', message);
      return res.status(500).json({ error: message });
    }
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
