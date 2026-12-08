**New Flooring Request Section ✅✅✅✅**

If the URL does not have a request ID, then we need to see if the client wants to request a new flooring request. There will be the address fields. We first check how many requests are pending for the current client and if there are any outstanding bills, if there are, then the client is informed to review current flooring requests and cannot create new requests.



If all is well, then we allow the user to populate the address field, and then click on "submit new request" action button. If the address already has one request attached from the same client, then we forward the client to the project details page of that particular project.



If not, then we create a new request, then forward the client to that request ID in that HTML.





**Holistic, buttons**

Inputs should be disabled depending on the role! It will be done on the initial load. Check the comments for this.



More buttons are needed, a submit button is needed on overall project details which reverts back upon error, the SQL backend should return the overall project details and then it would need to be rendered. 



A submit button at top right of the Service Address section to edit the address. This is editable by the client only. After submit, we return back the data from the SQL to re-render.



A submit button for rooms breakdown, that is at the bottom of that section. It takes the fields from the HTML and passes it on holistically to the backend for that particular room only, then it re-renders based on the data returned.



**Quote Section**

A submit button for quote overview on the top right, alongside the refresh button. This passes ONLY the status, proposed dates, and note data to the backend via server.js, and then re-renders based on returned data.



A submit button, new quote line, and delete quote line (associated per quote line, appearing next to one instead of the bottom) button at the bottom for Quote Line Items. The submit button commits these changes. Note that the submission, if successful, creates another quote with a new quote ID and new quote line items (negotiations are not carried over). The old quote ID is preserved for version history.



**Bill Section**

A submit button for bill overview right next to the refresh button. It only takes in the status input. It re renders based on returned data.



A submit button, new bill line, and delete bill line (associated per bill line, appearing next to one instead of the bottom) button at the bottom for Bill Line Items. The submit button commits these changes. Note that the submission, if successful, creates another bill with a new bill ID and the new bill line items which are edited or deleted (negotiations are not carried over). The old bill ID is preserved for version history.



Each bill may have an associated payment. This is based on the client submitting a payment. A button needs to be added in order to submit the payment. Associated payment would need to retrieve data from the backend showing the totals of the bill items.



**Negotiations Section**

How it should be rendered is like a text message. On the left, it would be the client, on the right, it would be the contractor messages. There would be a button to send messages, it should then retrieve the negotiation chain again and then re render. Server.js handles the sender column.

