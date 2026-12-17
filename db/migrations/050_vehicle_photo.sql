-- One main photo per vehicle: the file name under vehicles/photos next to the database (services/vehiclePhotos.js).
ALTER TABLE vehicles ADD COLUMN photo TEXT;
