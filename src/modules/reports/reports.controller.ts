import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { StationReportQuery } from './reports.schema.js';
import { formatStationReportCsv, getStationReport } from './reports.service.js';

export function getStationReportHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const query = req.query as StationReportQuery;
  const report = getStationReport(stationId, query);

  if (query.format === 'csv') {
    const csv = formatStationReportCsv(report.rows);
    const filename = `safar-station-report-${report.from ?? 'start'}-to-${report.to ?? 'end'}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(csv);
    return;
  }

  sendSuccess(res, report);
}

