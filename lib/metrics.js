const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

function loadMetrics(filePath) {
  const abs = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
  const doc = yaml.load(fs.readFileSync(abs, 'utf8'));
  if (!doc || !Array.isArray(doc.metrics)) {
    throw new Error('metrics.yaml 缺少 metrics');
  }
  return doc;
}

function derive(definition, base) {
  const byId = {};
  for (const metric of definition.metrics) {
    if (metric.column) {
      byId[metric.id] = Number(base[metric.column] ?? 0);
    }
  }
  for (const metric of definition.metrics) {
    if (!metric.formula) continue;
    if (metric.formula.type === 'difference') {
      byId[metric.id] = byId[metric.formula.minuend] - byId[metric.formula.subtrahend];
    } else if (metric.formula.type === 'ratio') {
      const denominator = byId[metric.formula.denominator];
      if (!denominator) {
        byId[metric.id] = null;
      } else if (metric.formula.round === 'integer') {
        byId[metric.id] = Math.round(byId[metric.formula.numerator] / denominator);
      } else {
        byId[metric.id] = Number((byId[metric.formula.numerator] / denominator).toFixed(metric.formula.round));
      }
    }
  }
  const response = {};
  for (const metric of definition.metrics) {
    const value = byId[metric.id];
    response[metric.response] = value;
    if (metric.unit === 'cents') {
      const yuanKey = metric.response.replace(/_cents$/, '_yuan');
      response[yuanKey] = value == null ? null : Number((value / 100).toFixed(2));
    }
  }
  return response;
}

module.exports = { loadMetrics, derive };
