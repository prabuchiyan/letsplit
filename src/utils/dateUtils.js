/**
 * Format a Date instance in local calendar time as YYYY-MM-DD.
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
function formatIsoDate(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error(`date must be a valid Date instance, received: ${String(date)}`);
  }

  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

module.exports = {
  formatIsoDate,
};
