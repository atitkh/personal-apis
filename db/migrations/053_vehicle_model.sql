-- A 3D model (GLB) per vehicle, stored like its photo, and the credit line a model's licence may require.
ALTER TABLE vehicles ADD COLUMN model_file TEXT;
ALTER TABLE vehicles ADD COLUMN model_credit TEXT;
