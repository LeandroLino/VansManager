# VansManager API Documentation

## 1. Project Overview

VansManager is a backend service for a "Digital Board" mobile-first application designed to connect drivers and passengers for inter-city trips. The MVP focuses on allowing drivers to post scheduled trips and passengers to find them and initiate contact via WhatsApp.

## 2. Technologies Used

-   **Backend:** Node.js, Express.js
-   **Database:** PostgreSQL
-   **ORM:** Prisma
-   **Authentication:** JSON Web Tokens (JWT)
-   **Containerization:** Docker, Docker Compose

---

## 3. API Endpoints

### 3.1. Authentication

#### **`POST /register`**
-   **Description:** Registers a new user or re-sends a verification code to a pending user.
-   **Authentication:** Public.
-   **Request Body:**
    ```json
    {
        "phone": "+5511999998888",
        "role": "DRIVER",
        "email": "driver@example.com",
        "password": "mySecurePassword"
    }
    ```
-   **Success Response (201 Created):**
    ```json
    {
        "message": "User pre-registered. Verification SMS sent.",
        "userId": "some-uuid-string"
    }
    ```

#### **`POST /login/sms/request`**
-   **Description:** Requests a one-time login code via SMS.
-   **Authentication:** Public.
-   **Request Body:**
    ```json
    {
        "phone": "+5511999998888"
    }
    ```
-   **Success Response (200 OK):**
    ```json
    {
        "message": "If your number is registered, you will receive a code."
    }
    ```

#### **`POST /login/sms/verify`**
-   **Description:** Verifies the SMS code and returns a JWT for the user session. Activates the user if they were pending verification.
-   **Authentication:** Public.
-   **Request Body:**
    ```json
    {
        "phone": "+5511999998888",
        "code": "123456"
    }
    ```
-   **Success Response (200 OK):**
    ```json
    {
        "token": "a.jwt.token.string"
    }
    ```

#### **`POST /login/password`**
-   **Description:** Secondary login method using email and password.
-   **Authentication:** Public.
-   **Request Body:**
    ```json
    {
        "email": "driver@example.com",
        "password": "mySecurePassword"
    }
    ```
-   **Success Response (200 OK):**
    ```json
    {
        "token": "a.jwt.token.string"
    }
    ```

#### **`GET /me`**
-   **Description:** Retrieves the profile information of the currently authenticated user.
-   **Authentication:** Private (Requires Bearer Token).
-   **Success Response (200 OK):**
    ```json
    {
        "id": "user-uuid",
        "email": "driver@example.com",
        "phone": "+5511999998888",
        "status": "ACTIVE",
        "role": "DRIVER",
        "createdAt": "2025-12-05T10:00:00.000Z"
    }
    ```

### 3.2. Trips

#### **`POST /trips`**
-   **Description:** Creates a new trip.
-   **Authentication:** Private (Requires Bearer Token for a `DRIVER` user).
-   **Request Body:**
    ```json
    {
        "origin": "São Paulo",
        "destination": "Rio de Janeiro",
        "departureTime": "2025-12-06T10:00:00Z",
        "availableSeats": 4,
        "allowsPackages": true
    }
    ```
-   **Success Response (201 Created):** Returns the newly created trip object.

#### **`GET /trips`**
-   **Description:** Lists all available trips. Can be filtered by query parameters.
-   **Authentication:** Private (Requires Bearer Token for any user).
-   **Query Parameters (Optional):**
    -   `origin` (string)
    -   `destination` (string)
    -   `departureDate` (string, format: `YYYY-MM-DD`)
-   **Success Response (200 OK):** Returns an array of trip objects (without driver details).

#### **`GET /trips/:tripId`**
-   **Description:** Retrieves the details of a single trip, including the driver's phone number for contact.
-   **Authentication:** Private (Requires Bearer Token for any user).
-   **Success Response (200 OK):** Returns a single trip object with an included `driver` object.
    ```json
    {
        "id": "trip-uuid",
        "origin": "São Paulo",
        "destination": "Rio de Janeiro",
        "driver": {
            "id": "driver-uuid",
            "phone": "+5511999998888"
        }
    }
    ```

### 3.3. Ratings

#### **`POST /trips/:tripId/rate`**
-   **Description:** Allows a passenger to rate a trip.
-   **Authentication:** Private (Requires Bearer Token for a `PASSENGER` user).
-   **Request Body:**
    ```json
    {
        "score": 5,
        "comment": "Ótima viagem!"
    }
    ```
-   **Success Response (201 Created):** Returns the newly created rating object.

---

## 4. Core Logic

-   **Roles:** The system has two roles: `DRIVER` and `PASSENGER`. Only `DRIVER`s can create trips. Only `PASSENGER`s can rate trips.
-   **Trip Lifecycle:** A driver creates a trip. Passengers can list all trips and view the details of a specific trip to get the driver's phone number and initiate contact.
-   **Rating Logic:** A passenger can rate a specific trip only once. A driver cannot rate their own trip. The rating is associated with the trip and the driver of that trip.
