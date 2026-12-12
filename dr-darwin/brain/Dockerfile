FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./
COPY data ./data
# The driver app's signal snapshot, so both use the same signal IDs (compose passes it as "appdata").
COPY --from=appdata signals-blr.json ./data/signals-blr.json
EXPOSE 8100
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8100"]
