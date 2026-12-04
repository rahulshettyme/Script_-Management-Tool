# CONFIG: isMultithreaded = False
# CONFIG: batchSize = 25
# CONFIG: enableGeofencing = False
# CONFIG: allowAdditionalAttributes = False
# EXPECTED_INPUT_COLUMNS: CA Name, CA ID, farmerId, Status, API response, srPlotId

def run(data, token, env_config):
    import pandas as pd
    import builtins
    import concurrent.futures
    import requests
    import json
    import requests
    import json
    import time
    import datetime
    from datetime import timedelta

    def _log_req(method, url, **kwargs):

        def _debug_jwt(token_str):
            try:
                if not token_str or len(token_str) < 10:
                    return 'Invalid/Empty Token'
                if token_str.startswith('Bearer '):
                    token_str = token_str.replace('Bearer ', '')
                parts = token_str.split('.')
                if len(parts) < 2:
                    return 'Not a JWT'
                payload = parts[1]
                pad = len(payload) % 4
                if pad:
                    payload += '=' * (4 - pad)
                import base64
                decoded = base64.urlsafe_b64decode(payload).decode('utf-8')
                claims = json.loads(decoded)
                user = claims.get('preferred_username') or claims.get('sub')
                iss = claims.get('iss', '')
                tenant = iss.split('/')[-1] if '/' in iss else 'Unknown'
                return f'User: {user} | Tenant: {tenant}'
            except Exception as e:
                return f'Decode Error: {e}'
        headers = kwargs.get('headers', {})
        auth_header = headers.get('Authorization', 'None')
        token_meta = _debug_jwt(auth_header)
        print(f'[API_DEBUG] ----------------------------------------------------------------')
        print(f'[API_DEBUG] 🚀 REQUEST: {method} {url}')
        print(f'[API_DEBUG] 🔑 TOKEN META: {token_meta}')
        payload = kwargs.get('json') or kwargs.get('data')
        if not payload:
            files = kwargs.get('files')
            if files and isinstance(files, dict):
                if 'dto' in files:
                    val = files['dto']
                    if isinstance(val, (list, tuple)) and len(val) > 1:
                        payload = f'[Multipart DTO] {val[1]}'
                    else:
                        payload = f'[Multipart DTO] {val}'
                else:
                    payload = f'[Multipart Files] Keys: {list(files.keys())}'
        if not payload:
            payload = 'No Payload'
        payload_type = 'JSON' if kwargs.get('json') else 'Data'
        if payload_type == 'Data' and isinstance(payload, str):
            try:
                json.loads(payload)
                payload_type = 'Data (JSON)'
            except:
                pass
        if not kwargs.get('json') and (not kwargs.get('data')) and (not payload_type == 'Data (JSON)'):
            payload_type = 'Unknown/Multipart'
        try:
            if method == 'GET':
                resp = requests.get(url, **kwargs)
            elif method == 'POST':
                resp = requests.post(url, **kwargs)
            elif method == 'PUT':
                resp = requests.put(url, **kwargs)
            elif method == 'DELETE':
                resp = requests.delete(url, **kwargs)
            else:
                resp = requests.request(method, url, **kwargs)
            body_preview = 'Binary/No Content'
            try:
                if not resp.text or not resp.text.strip():
                    body_preview = '[Empty Response]'
                else:
                    try:
                        json_obj = resp.json()
                        body_preview = json.dumps(json_obj, indent=2)
                    except:
                        body_preview = resp.text[:4000]
            except:
                pass
            status_icon = '✅' if 200 <= resp.status_code < 300 else '❌'
            print(f'[API_DEBUG] {status_icon} RESPONSE [{resp.status_code}]')
            print(f'[API_DEBUG] 📄 BODY:\n{body_preview}')
            print(f'[API_DEBUG] ----------------------------------------------------------------\n')
            return resp
        except Exception as e:
            print(f'[API_DEBUG] ❌ EXCEPTION: {e}')
            print(f'[API_DEBUG] ----------------------------------------------------------------\n')
            raise e

    def _log_get(url, **kwargs):
        return _log_req('GET', url, **kwargs)

    def _log_post(url, **kwargs):
        return _log_req('POST', url, **kwargs)

    def _log_put(url, **kwargs):
        return _log_req('PUT', url, **kwargs)

    def _log_delete(url, **kwargs):
        return _log_req('DELETE', url, **kwargs)

    def _safe_iloc(row, idx):
        try:
            if isinstance(row, dict):
                keys = list(row.keys())
                if 0 <= idx < len(keys):
                    val = row[keys[idx]]
                    return val.strip() if isinstance(val, str) else val
                return None
            elif isinstance(row, list):
                if 0 <= idx < len(row):
                    return row[idx]
                return None
            return row.iloc[idx]
        except:
            return None
    import sys
    sys.argv = [sys.argv[0]]
    builtins.data = data
    builtins.data_df = pd.DataFrame(data)
    import os
    valid_token_path = os.path.join(os.getcwd(), 'valid_token.txt')
    if os.path.exists(valid_token_path):
        try:
            with open(valid_token_path, 'r') as f:
                forced_token = f.read().strip()
            if len(forced_token) > 10:
                print(f'[API_DEBUG] ⚠️ OVERRIDE: Using token from valid_token.txt')
                token = forced_token
        except Exception:
            pass
    builtins.token = token
    builtins.base_url = env_config.get('apiBaseUrl')
    base_url = builtins.base_url
    env_key = env_config.get('environment')
    file_path = 'Uploaded_File.xlsx'
    builtins.file_path = file_path
    env_url = base_url
    builtins.env_url = base_url

    class MockCell:

        def __init__(self, row_data, key):
            self.row_data = row_data
            self.key = key

        @property
        def value(self):
            return self.row_data.get(self.key)

        @value.setter
        def value(self, val):
            self.row_data[self.key] = val

    class MockSheet:

        def __init__(self, data):
            self.data = data

        def cell(self, row, column, value=None):
            idx = row - 2
            if not 0 <= idx < len(self.data):
                return MockCell({}, 'dummy')
            row_data = self.data[idx]
            keys = list(row_data.keys())
            if 1 <= column <= len(keys):
                key = keys[column - 1]
            elif 'output_columns' in dir(builtins) and 0 <= column - 1 < len(builtins.output_columns):
                key = builtins.output_columns[column - 1]
            else:
                key = f'Column_{column}'
            cell = MockCell(row_data, key)
            if value is not None:
                cell.value = value
            return cell

        @property
        def max_row(self):
            return len(self.data) + 1

    class MockWorkbook:

        def __init__(self, data_or_builtins):
            if hasattr(data_or_builtins, 'data'):
                self.data = data_or_builtins.data
            else:
                self.data = data_or_builtins

        def __getitem__(self, key):
            return MockSheet(self.data)

        @property
        def sheetnames(self):
            return ['Sheet1', 'Environment_Details', 'Plot_details', 'Sheet']

        def save(self, path):
            import json
            print(f'[MOCK] Excel saved to {path}')
            try:
                print('[OUTPUT_DATA_DUMP]')
                print(json.dumps(self.data))
                print('[/OUTPUT_DATA_DUMP]')
            except:
                pass

        @property
        def active(self):
            return MockSheet(self.data)
    wk = MockWorkbook(builtins)
    builtins.wk = wk
    builtins.wb = wk
    wb = wk

    def excel_to_iso_date(val, col_name=None):
        """
    Converts an Excel date serial number or a date string to ISO 8601 format (YYYY-MM-DDT00:00:00.000Z).
    Handles Excel's 1900 leap year bug for numeric serials.
    Only converts numeric values if the column name implies a date.
    """
        if val is None or val == '':
            return None
        if isinstance(val, (int, float)):
            if col_name and any((keyword in col_name.lower() for keyword in ['date', 'dos', 'dob', 'time', 'sowing', 'pruning', 'harvest'])):
                try:
                    base_date = datetime.datetime(1899, 12, 30)
                    dt = base_date + timedelta(days=val)
                    if val >= 61:
                        dt -= timedelta(days=1)
                    return dt.isoformat(timespec='milliseconds') + 'Z'
                except (ValueError, TypeError):
                    pass
            else:
                return val
        if isinstance(val, str):
            val = val.strip()
            date_formats = ['%Y-%m-%d', '%d-%m-%Y', '%m-%d-%Y', '%Y/%m/%d', '%d/%m/%Y', '%m/%d/%Y', '%Y-%m-%dT%H:%M:%S.%fZ', '%Y-%m-%dT%H:%M:%S.%f', '%Y-%m-%dT%H:%M:%S', '%Y-%m-%d %H:%M:%S', '%Y-%m-%d %H:%M']
            for fmt in date_formats:
                try:
                    dt = datetime.datetime.strptime(val, fmt)
                    return dt.isoformat(timespec='milliseconds') + 'Z'
                except ValueError:
                    continue
        return val

    def _user_run(data, token, env_config):
        import builtins
        builtins.token = token
        batch_size = 25
        i = 0
        while i < len(data):
            current_batch_payload = []
            current_batch_original_rows = []
            batch_end = min(i + batch_size, len(data))
            for j in range(i, batch_end):
                row = data[j]
                ca_id = row.get('CA ID')
                farmer_id = row.get('farmerId')
                if ca_id is None or farmer_id is None:
                    row['Status'] = 'Failed'
                    row['API response'] = "Missing 'CA ID' or 'farmerId' in Excel row. Skipping this entry for API calls."
                    continue
                current_batch_payload.append({'croppableAreaId': int(ca_id), 'farmerId': int(farmer_id)})
                current_batch_original_rows.append(row)
            if current_batch_payload:
                pr_batch_url = f'{base_url}/services/farm/api/croppable-areas/plot-risk/batch'
                successful_pr_batch_rows_for_status = []
                print(f'[API_CALL] PR_Batch: POST {pr_batch_url} with {len(current_batch_payload)} items...')
                try:
                    pr_batch_response = _log_post(pr_batch_url, headers={'Authorization': f'Bearer {builtins.token}'}, json=current_batch_payload)
                    if pr_batch_response.ok:
                        print(f'[API_RESPONSE] PR_Batch: Success (Status: {pr_batch_response.status_code})')
                        for idx, batch_item in enumerate(current_batch_payload):
                            original_row = current_batch_original_rows[idx]
                            original_row['Status'] = 'QUEUED_FOR_PR_STATUS'
                            successful_pr_batch_rows_for_status.append((original_row, batch_item['croppableAreaId']))
                    else:
                        error_message = f'PR_Batch API failed (Status: {pr_batch_response.status_code}). Response: {pr_batch_response.text}'
                        print(f'[API_ERROR] PR_Batch: {error_message}')
                        for original_row in current_batch_original_rows:
                            if original_row.get('Status') != 'Failed':
                                original_row['Status'] = 'Failed'
                                original_row['API response'] = error_message
                except requests.exceptions.RequestException as e:
                    error_message = f'PR_Batch API request failed: {e}'
                    print(f'[API_ERROR] PR_Batch: {error_message}')
                    for original_row in current_batch_original_rows:
                        if original_row.get('Status') != 'Failed':
                            original_row['Status'] = 'Failed'
                            original_row['API response'] = error_message
                if successful_pr_batch_rows_for_status:
                    print(f'[DELAY] Waiting 10 seconds before calling PR_Status API for {len(successful_pr_batch_rows_for_status)} IDs...')
                    time.sleep(10)
                    pr_status_url = f'{base_url}/services/farm/api/croppable-areas/async/plot-risk/status'
                    ca_ids_for_status_query = [str(item[1]) for item in successful_pr_batch_rows_for_status]
                    query_params = {'croppableAreaIds': ','.join(ca_ids_for_status_query)}
                    print(f'[API_CALL] PR_Status: GET {pr_status_url} with query params: {query_params['croppableAreaIds']}...')
                    try:
                        pr_status_response = _log_get(pr_status_url, headers={'Authorization': f'Bearer {builtins.token}'}, params=query_params)
                        if pr_status_response.ok:
                            pr_status_data = pr_status_response.json()
                            print(f'[API_RESPONSE] PR_Status: Success (Status: {pr_status_response.status_code})')
                            for original_row, ca_id in successful_pr_batch_rows_for_status:
                                ca_id_str = str(ca_id)
                                ca_status_list = pr_status_data.get(ca_id_str)
                                if ca_status_list and isinstance(ca_status_list, list) and (len(ca_status_list) > 0):
                                    first_status_item = ca_status_list[0]
                                    plot_risk = first_status_item.get('plotRisk', {})
                                    status_value = plot_risk.get('status')
                                    if status_value:
                                        original_row['Status'] = status_value
                                    else:
                                        original_row['Status'] = 'Failed_PR_Status_Missing_PlotRisk_Status'
                                    message_value = plot_risk.get('message') or plot_risk.get('errorMessage')
                                    if message_value:
                                        original_row['API response'] = message_value
                                    sr_plot_id_value = first_status_item.get('_id') or first_status_item.get('srPlotId')
                                    if sr_plot_id_value:
                                        original_row['srPlotId'] = sr_plot_id_value
                                    else:
                                        original_row['srPlotId'] = None
                                else:
                                    original_row['Status'] = 'Failed_PR_Status_No_Data'
                                    original_row['API response'] = f"No status data found for CA ID '{ca_id_str}' in PR_Status response. Raw response may vary."
                                    print(f"[WARNING] PR_Status: No detailed status data found for CA ID '{ca_id_str}'.")
                        else:
                            error_message = f'PR_Status API failed (Status: {pr_status_response.status_code}). Response: {pr_status_response.text}'
                            print(f'[API_ERROR] PR_Status: {error_message}')
                            for original_row, _ in successful_pr_batch_rows_for_status:
                                original_row['Status'] = 'Failed_PR_Status_API_Error'
                                original_row['API response'] = error_message
                    except requests.exceptions.RequestException as e:
                        error_message = f'PR_Status API request failed: {e}'
                        print(f'[API_ERROR] PR_Status: {error_message}')
                        for original_row, _ in successful_pr_batch_rows_for_status:
                            original_row['Status'] = 'Failed_PR_Status_Request_Error'
                            original_row['API response'] = error_message
            i = batch_end
        return data
    res = _user_run(data, token, env_config)
    try:
        if res is None and hasattr(builtins, 'data_df'):
            import pandas as pd
            if isinstance(builtins.data_df, pd.DataFrame):
                res = builtins.data_df.where(pd.notnull(builtins.data_df), None).to_dict(orient='records')
    except Exception as e:
        print(f'[Warn] Failed to sync data_df to result: {e}')
    return res
