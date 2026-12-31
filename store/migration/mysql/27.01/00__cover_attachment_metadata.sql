-- Only SQLite reads the blob to reach the columns after it. InnoDB keeps it off the row.
SELECT 1;
