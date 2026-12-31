import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { StationReportQuery } from './reports.schema.js';
import { formatStationReportCsv, getStationReport } from './reports.service.js';

export const getStationReportHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const query = req.validated!.query as StationReportQuery;
  const report = await getStationReport(stationId, query);

  if (query.format === 'csv') {
    const csv = formatStationReportCsv(report.rows);
    const filename = `safar-station-report-${report.from ?? 'start'}-to-${report.to ?? 'end'}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(csv);
    return;
  }

  sendSuccess(res, report);
};

